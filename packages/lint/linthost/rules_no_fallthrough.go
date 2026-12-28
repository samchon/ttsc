// noFallthrough: `switch` cases whose end is reachable and that spill into
// the next `case` / `default` label without an intentional-fallthrough
// comment.
//
// The rule mirrors ESLint's `no-fallthrough` semantics:
//
//   - The analysis of completion.go decides whether the end of a case is
//     reachable, that is whether its statement list can complete normally.
//   - An intentional fallthrough is marked by the last comment before
//     the next case label (or, when the case body is exactly one block
//     statement, the last comment before that block's closing brace)
//     matching the fallthrough comment pattern. The default pattern is
//     ESLint's `/falls?\s?through/i`. Directive comments
//     (`eslint-disable-next-line …`, `lint-disable …`, `globals …`) are
//     never markers even when their text happens to match.
//   - `commentPattern`, `allowEmptyCase`, and
//     `reportUnusedFallthroughComment` options match the upstream
//     schema. A custom `commentPattern` replaces the default marker
//     pattern entirely, exactly like ESLint.
//
// https://eslint.org/docs/latest/rules/no-fallthrough
package linthost

import (
  "cmp"
  "encoding/json"
  "regexp"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

// noFallthroughDefaultCommentPattern is ESLint's DEFAULT_FALLTHROUGH_COMMENT
// (`/falls?\s?through/iu`) translated to RE2. It accepts `fall through`,
// `falls through`, `fallthrough`, `fallsthrough`, any letter case.
var noFallthroughDefaultCommentPattern = regexp.MustCompile(`(?i)falls?\s?through`)

// noFallthroughDirectivePattern ports ESLint's shared `directivesPattern`
// and extends it with the `lint-*` directive family this host also
// recognizes (see directives.go). A directive comment is configuration,
// not documentation, so it never counts as an intentional-fallthrough
// marker even when its text matches the comment pattern (e.g.
// `// eslint-enable no-fallthrough`).
var noFallthroughDirectivePattern = regexp.MustCompile(
  `^(?:eslint(?:-env|-enable|-disable(?:(?:-next)?-line)?)?|lint-(?:enable|disable(?:(?:-next)?-line)?)|exported|globals?)(?:\s|$)`,
)

// noFallthroughOptions mirrors the upstream rule's options schema.
type noFallthroughOptions struct {
  // CommentPattern replaces the default fallthrough marker pattern when
  // non-empty. Compiled as an RE2 expression against the comment's inner
  // text; ValidateOptions refuses an invalid one.
  CommentPattern string `json:"commentPattern"`
  // AllowEmptyCase suppresses the blank-line heuristic for empty cases:
  // by default an empty case separated from the next label by at least
  // one blank line is treated as an accidental fallthrough.
  AllowEmptyCase bool `json:"allowEmptyCase"`
  // ReportUnusedFallthroughComment reports fallthrough marker comments on
  // cases that cannot actually fall through (e.g. after a `break`).
  ReportUnusedFallthroughComment bool `json:"reportUnusedFallthroughComment"`
}

type noFallthrough struct{ optionsRule }

var noFallthroughOptionsCache = newJSONOptionsCache[noFallthroughOptions](nil)

func (noFallthrough) Name() string           { return "no-fallthrough" }
func (noFallthrough) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindSwitchStatement} }
func (noFallthrough) ValidateOptions(raw json.RawMessage) error {
  return cmp.Or(validatePatternOptions(raw, "commentPattern"), noFallthroughOptionsCache.validate(raw))
}
func (noFallthrough) Check(ctx *Context, node *shimast.Node) {
  opts, _ := noFallthroughOptionsCache.getForContext(ctx)
  pattern := noFallthroughDefaultCommentPattern
  if opts.CommentPattern != "" {
    if custom, err := ctx.compileUserPattern(opts.CommentPattern); err == nil {
      pattern = custom
    }
  }
  clauses := node.AsSwitchStatement().CaseBlock.AsCaseBlock().Clauses.Nodes
  for i := 0; i+1 < len(clauses); i++ {
    next := clauses[i+1]
    stmts := clauses[i].CaseOrDefaultClauseData().Statements.Nodes
    // ESLint calls this `isSwitchExitReachable`: the code path segment at
    // the end of the case's consequent is reachable, i.e. the statement
    // list can complete normally.
    endReachable := statementListCompletion(stmts).normal
    // The last case never falls through (there is no next label), which
    // the `i+1 < len(clauses)` loop bound already guarantees.
    fallsThrough := endReachable &&
      (len(stmts) > 0 ||
        (!opts.AllowEmptyCase && noFallthroughHasBlankLinesBetween(ctx.File, clauses[i], next)))
    commentPos, commentEnd, hasMarker := noFallthroughMarkerComment(ctx.File, clauses[i], stmts, next, pattern)
    if fallsThrough && !hasMarker {
      label := "case"
      if next.Kind == shimast.KindDefaultClause {
        label = "default"
      }
      ctx.Report(next, "Expected a 'break' statement before '"+label+"'.")
    } else if opts.ReportUnusedFallthroughComment && !endReachable && hasMarker {
      ctx.ReportRange(commentPos, commentEnd, "Found a comment that would permit fallthrough, but case cannot fall through.")
    }
  }
}

// noFallthroughHasBlankLinesBetween reports whether at least one blank
// line separates the end of `clause` from the first token of `next`
// (comments between them are skipped, exactly like ESLint's
// `getTokenAfter`). ESLint treats a blank-line gap after an empty case as
// an accidental fallthrough unless `allowEmptyCase` is set.
func noFallthroughHasBlankLinesBetween(file *shimast.SourceFile, clause, next *shimast.Node) bool {
  text := file.Text()
  nextToken := shimscanner.SkipTrivia(text, next.Pos())
  endLine := shimscanner.GetECMALineOfPosition(file, clause.End())
  nextLine := shimscanner.GetECMALineOfPosition(file, nextToken)
  return nextLine > endLine+1
}

// noFallthroughMarkerComment locates ESLint's intentional-fallthrough
// marker for the transition `clause` → `next` and returns its source
// range. Two positions are eligible, checked in upstream order:
//
//  1. When the case body is exactly one block statement, the last
//     comment before the block's closing brace.
//  2. The last comment between the end of `clause` and the `case` /
//     `default` keyword of `next`.
//
// Only the LAST comment of each region counts (`getCommentsBefore(...).pop()`
// upstream), so an unrelated comment after the marker invalidates it.
func noFallthroughMarkerComment(
  file *shimast.SourceFile,
  clause *shimast.Node,
  stmts []*shimast.Node,
  next *shimast.Node,
  pattern *regexp.Regexp,
) (pos, end int, ok bool) {
  text := file.Text()
  if len(stmts) == 1 && stmts[0].Kind == shimast.KindBlock {
    // The exclusive end covers the `}` token.
    if p, e, found := lastCommentInTrivia(text, blockInteriorStart(text, stmts[0]), stmts[0].End()-1); found &&
      isNoFallthroughMarker(text[p:e], pattern) {
      return p, e, true
    }
  }
  nextToken := shimscanner.SkipTrivia(text, next.Pos())
  if p, e, found := lastCommentInTrivia(text, clause.End(), nextToken); found &&
    isNoFallthroughMarker(text[p:e], pattern) {
    return p, e, true
  }
  return 0, 0, false
}

// blockInteriorStart returns the offset just past a block's last interior
// token: after the final statement when the block has one, otherwise
// after the opening `{`. The region from there to the closing brace is
// trivia-only.
func blockInteriorStart(text string, block *shimast.Node) int {
  if statements := block.Statements(); len(statements) > 0 {
    return statements[len(statements)-1].End()
  }
  return shimscanner.SkipTrivia(text, block.Pos()) + 1
}

// isNoFallthroughMarker reports whether one raw comment token (delimiters
// included) is an intentional-fallthrough marker: its inner text matches
// the configured pattern and it is not a directive comment. Mirrors
// upstream `isFallThroughComment`, which tests the un-trimmed comment
// value against the pattern but the trimmed value against the directive
// pattern.
func isNoFallthroughMarker(raw string, pattern *regexp.Regexp) bool {
  value := commentInnerText(raw)
  return pattern.MatchString(value) &&
    !noFallthroughDirectivePattern.MatchString(strings.TrimSpace(value))
}

func init() {
  Register(noFallthrough{})
}
