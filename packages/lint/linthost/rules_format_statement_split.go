package linthost

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

// formatStatementSplit puts every statement in a statement list on its
// own physical line, mirroring Prettier's "one statement per line"
// layout. Prettier never leaves two statements sharing a source line,
// `const a = 1; let b = 2;` becomes two lines, and this rule is the
// always-on equivalent.
//
// Scope is every statement list the language produces: the SourceFile
// body, every Block and ModuleBlock, and the statement lists of `case`
// and `default` clauses. The rule registers for KindSourceFile, reads
// the lists from the file's sourceLayout and emits one finding that may
// carry many TextEdits.
//
// Per-statement decision:
//
//  1. Find the statement's first non-trivia byte.
//  2. If it is the first non-whitespace byte on its physical line, the
//     statement already starts its own line, abstain (that is
//     `format/indent`'s surface).
//  3. Otherwise another statement precedes it on the same line. Replace
//     the whitespace run immediately before the statement (back to the
//     previous non-whitespace char) with EOL + indent(depth).
//
// Safety: abstain for a statement whose inter-statement gap holds a
// `//` or `/*` comment. Re-emitting EOL + indent over that gap would
// delete the comment, so the rule leaves the bytes untouched and a
// later pass (or the user) handles it.
//
// Idempotent: once each statement is alone on its line, step 2 abstains
// for all of them and the rule emits nothing.
type formatStatementSplit struct{ optionsRule }

// formatStatementSplitOptions carries the indentation + EOL settings the
// rule needs to synthesize the inserted line break. The JSON tags match
// the `format` block keys the config layer mirrors in (see
// `expandFormatBlock` in config_format.go).
type formatStatementSplitOptions struct {
  TabWidth  *int    `json:"tabWidth"`
  UseTabs   *bool   `json:"useTabs"`
  EndOfLine *string `json:"endOfLine"`
}

func (formatStatementSplit) Name() string   { return "format/statement-split" }
func (formatStatementSplit) IsFormat() bool { return true }
func (formatStatementSplit) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}

func (formatStatementSplit) Check(ctx *Context, node *shimast.Node) {
  if ctx == nil || ctx.File == nil {
    return
  }
  layout := loadFormatLayout(ctx)
  var edits []TextEdit
  eachStatementSplit(ctx, func(list statementList, _, pos, end int) {
    edits = append(edits, TextEdit{Pos: pos, End: end, Text: layout.eol + layout.indent(list.depth)})
  })
  if len(edits) == 0 {
    return
  }
  ctx.ReportRangeFix(
    edits[0].Pos,
    edits[0].End,
    "Each statement must begin on its own line.",
    edits...,
  )
}

// eachStatementSplit calls split for every statement that gets a line of its own,
// with its list, its place there, and the blanks that a line break replaces.
func eachStatementSplit(ctx *Context, split func(list statementList, index, pos, end int)) {
  src := ctx.File.Text()
  for _, list := range sourceLayoutOf(ctx).lists {
    // The statements of a list share their ancestors, so one of them answers
    // for all.
    ceded := indentCededToReflow(list.statements[0])
    // Preflight the whole immediate statement list before splitting any one
    // entry. Otherwise an early statement can move before a later boundary
    // comment makes that later statement abstain, leaving a half-formatted
    // list (`case 1:\n  f(); /* keep */ break;`). The structured printer also
    // abstains on this boundary, so statement-split must preserve the same
    // all-or-nothing safety floor.
    if ceded && statementsHaveCommentBetween(src, list.statements) {
      continue
    }
    for i := range list.statements {
      if pos, end, ok := statementSplitGap(ctx.File, list, i, ceded); ok {
        split(list, i, pos, end)
      }
    }
  }
}

// statementSplitGap returns the whitespace run before a statement that shares
// its line with a previous one, which a line break has to replace. ceded
// reports whether the list stands in an expression the printer lays out.
func statementSplitGap(file *shimast.SourceFile, list statementList, index int, ceded bool) (pos, end int, ok bool) {
  src := file.Text()
  stmt := list.statements[index]
  // Empty statements (`;`) carry no content. Splitting each one onto
  // its own line only multiplies blank-ish noise, so abstain.
  if stmt.Kind == shimast.KindEmptyStatement {
    return 0, 0, false
  }
  start := shimscanner.SkipTrivia(src, stmt.Pos())
  if start <= 0 || start > len(src) {
    return 0, 0, false
  }
  // Walk back over the whitespace run that precedes the statement.
  ws := start
  for ws > 0 && (src[ws-1] == ' ' || src[ws-1] == '\t') {
    ws--
  }
  if ws == 0 || src[ws-1] == '\n' {
    // First non-whitespace byte on its line already; that is
    // `format/indent`'s job, not this rule's.
    return 0, 0, false
  }
  // Do not split a statement off a leading-semicolon ASI guard
  // (`;(expr)`): the lone `;` before it is an empty-statement guard
  // that format/orphan-semi intentionally merged onto this line, and
  // re-splitting it would oscillate against that rule. The `;` is a
  // guard (not a terminator like `foo();bar()`) when only whitespace
  // precedes it back to the start of its line.
  if src[ws-1] == ';' {
    k := ws - 1
    for k > 0 && (src[k-1] == ' ' || src[k-1] == '\t') {
      k--
    }
    if k == 0 || src[k-1] == '\n' {
      return 0, 0, false
    }
  }
  // A block that is the only statement of its clause stays behind the
  // `case`/`default` label. Any other one gets a line of its own, and
  // format/indent then moves the lines inside it one level deeper. Where that
  // rule leaves them, the brace stays as well.
  if index == 0 && stmt.Kind == shimast.KindBlock &&
    (list.owner.Kind == shimast.KindCaseClause || list.owner.Kind == shimast.KindDefaultClause) &&
    (loneBlock(list.statements) != nil || statementIndentCeded(file, stmt)) {
    return 0, 0, false
  }
  // A statement sharing its line with the `{` that opened its own block,
  // where that block sits in expression position, has no brace owner:
  // format/indent cedes such a block's `}` to format/print-width, so
  // breaking the body out here would strand the brace on the last statement
  // and make that hybrid the cascade's fixed point — the one shape neither
  // rule can undo. Leave the block whole and let the printer decide whether
  // it reflows. The two rules read the same predicate, so they cede the same
  // blocks.
  if ceded && sharesLineWithBlockOpenBrace(file, stmt, start) {
    return 0, 0, false
  }
  // The gap behind the previous statement must be pure whitespace, because the
  // replacement would eat a `//` or `/*` in it or part the comment from its
  // statement. A statement begins with its trivia, so its own position is that
  // boundary; text inside a comment can look like one.
  if gapHasComment(src, stmt.Pos(), start) {
    return 0, 0, false
  }
  return ws, start, true
}

// statementsHaveCommentBetween reports whether a comment stands between two
// consecutive statements of a list. Prefix comments remain owned by the
// existing per-statement gap guard; suffix comments do not affect a split.
// Scanning every interior gap up front prevents an edit before one boundary
// from partially formatting a list whose later boundary is intentionally
// immutable.
func statementsHaveCommentBetween(src string, statements []*shimast.Node) bool {
  for i := 1; i < len(statements); i++ {
    if gapHasComment(src, statements[i-1].End(), shimscanner.SkipTrivia(src, statements[i].Pos())) {
      return true
    }
  }
  return false
}

// sharesLineWithBlockOpenBrace reports whether `start`, the first byte of a
// statement, sits on the same physical line as the `{` of the Block that
// directly contains it. It is the test for "this block is still written on one
// line", which is the state in which splitting the body out would strand the
// closing brace.
func sharesLineWithBlockOpenBrace(file *shimast.SourceFile, stmt *shimast.Node, start int) bool {
  src := file.Text()
  block := stmt.Parent
  if block == nil || block.Kind != shimast.KindBlock {
    return false
  }
  open := shimscanner.SkipTrivia(src, block.Pos())
  if open < 0 || open >= len(src) || src[open] != '{' {
    return false
  }
  return lineStartOffset(file, open) == lineStartOffset(file, start)
}

// gapHasComment reports whether the byte range [start, end) contains the
// opening bytes of a `//` or `/*` comment. The split rule abstains when
// the inter-statement gap carries a comment so its line-break insertion
// never deletes the comment.
func gapHasComment(src string, start, end int) bool {
  if start < 0 {
    start = 0
  }
  for i := start; i+1 < end && i+1 < len(src); i++ {
    if src[i] == '/' && (src[i+1] == '/' || src[i+1] == '*') {
      return true
    }
  }
  return false
}

// formatLayout is the resolved indentation + EOL snapshot the structural
// format rules share. Defaults match Prettier: 2-space indent, spaces
// (not tabs), LF newlines.
type formatLayout struct {
  tabWidth int
  useTabs  bool
  eol      string
}

// indent returns the indentation string for `depth` nesting levels:
// `depth` tab characters when useTabs, otherwise `depth * tabWidth`
// spaces.
func (l formatLayout) indent(depth int) string {
  if depth <= 0 {
    return ""
  }
  if l.useTabs {
    return strings.Repeat("\t", depth)
  }
  return strings.Repeat(" ", depth*l.tabWidth)
}

// loadFormatLayout decodes the shared tabWidth/useTabs/endOfLine options
// used by `format/statement-split` and `format/indent` and applies the
// Prettier defaults. Both rules carry the identical option struct shape,
// so the decode is funneled through the statement-split option struct.
var formatStatementSplitOptionsCache = newJSONOptionsCache[formatStatementSplitOptions](nil)

func loadFormatLayout(ctx *Context) formatLayout {
  opts, _ := formatStatementSplitOptionsCache.getForContext(ctx)
  layout := formatLayout{tabWidth: 2, useTabs: false, eol: "\n"}
  if opts.TabWidth != nil && *opts.TabWidth > 0 {
    layout.tabWidth = *opts.TabWidth
  }
  if opts.UseTabs != nil {
    layout.useTabs = *opts.UseTabs
  }
  if opts.EndOfLine != nil && *opts.EndOfLine == "crlf" {
    layout.eol = "\r\n"
  }
  return layout
}

func init() {
  Register(formatStatementSplit{})
}
