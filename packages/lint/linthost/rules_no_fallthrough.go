// noFallthrough: `switch` cases whose end is reachable and that spill into
// the next `case` / `default` label without an intentional-fallthrough
// comment.
//
// The rule mirrors ESLint's `no-fallthrough` semantics:
//
//   - Reachability is decided by a structured statement completion
//     analysis ("can this statement list complete normally?") that
//     composes blocks, `if/else`, loops, `switch`, labeled statements,
//     and `try/catch/finally`. Nested function bodies, class field
//     initializers, and static blocks keep separate code paths, so their
//     completions do not terminate the enclosing case; immediately evaluated
//     class heritage and computed names remain visible. The analysis is
//     deliberately implemented here
//     instead of reusing the checker's flow nodes: binder flow graphs
//     require a bound Program plus checker-side reachability walks,
//     while this rule must stay AST-only so the engine can keep running
//     it in the parallel no-checker lane.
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
  "strconv"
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

// commentInnerText strips the comment delimiters from a raw comment token
// and returns the interior verbatim — no trimming, no JSDoc `*` handling —
// matching ESLint's `comment.value`. (stripCommentDelimiters is not reused
// here because it trims and strips JSDoc stars, which would let anchored
// custom patterns match text ESLint would reject.)
func commentInnerText(raw string) string {
  if strings.HasPrefix(raw, "//") {
    return raw[2:]
  }
  return strings.TrimSuffix(strings.TrimPrefix(raw, "/*"), "*/")
}

// lastCommentInTrivia scans the trivia-only region text[from:to) and
// returns the source range of the last comment token in it. Both regions
// this rule inspects — between a clause end and the next case keyword,
// and between a block's last token and its closing brace — contain only
// whitespace and comments, so a local scan is exact.
func lastCommentInTrivia(text string, from, to int) (pos, end int, ok bool) {
  i := from
  for i < to {
    switch {
    case text[i] == '/' && i+1 < to && text[i+1] == '/':
      start := i
      i += 2
      for i < to && text[i] != '\n' && text[i] != '\r' {
        i++
      }
      pos, end, ok = start, i, true
    case text[i] == '/' && i+1 < to && text[i+1] == '*':
      start := i
      i += 2
      for i < to {
        if text[i] == '*' && i+1 < to && text[i+1] == '/' {
          i += 2
          break
        }
        i++
      }
      pos, end, ok = start, i, true
    default:
      i++
    }
  }
  return pos, end, ok
}

// caseCompletion records every way a statement can finish: normally, by
// return or throw, or through a labeled/unlabeled break or continue. The
// empty-string key stands for the unlabeled form. Enclosing constructs
// consume the completions they own and propagate the rest.
type caseCompletion struct {
  normal  bool
  returns bool
  // returnsNothing tells that one of the returns is a `return` without a value.
  returnsNothing bool
  throws         bool
  breaks         map[string]struct{}
  continues      map[string]struct{}
}

// expressionCompletion records abrupt paths created while evaluating an
// expression. In addition to ordinary exception edges, `yield` can resume via
// either generator.throw() or generator.return(), so both paths must survive
// into enclosing try/finally composition.
type expressionCompletion struct {
  returns bool
  throws  bool
}

func (c *expressionCompletion) merge(other expressionCompletion) {
  c.returns = c.returns || other.returns
  c.throws = c.throws || other.throws
}

func (c *caseCompletion) addBreak(label string) {
  if c.breaks == nil {
    c.breaks = map[string]struct{}{}
  }
  c.breaks[label] = struct{}{}
}

func (c *caseCompletion) addContinue(label string) {
  if c.continues == nil {
    c.continues = map[string]struct{}{}
  }
  c.continues[label] = struct{}{}
}

func (c *caseCompletion) hasBreak(label string) bool {
  _, ok := c.breaks[label]
  return ok
}

func (c *caseCompletion) hasContinue(label string) bool {
  _, ok := c.continues[label]
  return ok
}

func (c *caseCompletion) removeBreak(label string)    { delete(c.breaks, label) }
func (c *caseCompletion) removeContinue(label string) { delete(c.continues, label) }

// mergeAbrupt unions the other completion's abrupt paths into this one.
// normal is deliberately untouched; each composition rule computes it.
func (c *caseCompletion) mergeAbrupt(other caseCompletion) {
  c.returns = c.returns || other.returns
  c.returnsNothing = c.returnsNothing || other.returnsNothing
  c.throws = c.throws || other.throws
  for label := range other.breaks {
    c.addBreak(label)
  }
  for label := range other.continues {
    c.addContinue(label)
  }
}

// hasCompletion reports whether at least one control-flow path leaves the
// statement. An infinite loop with no reachable escape has no completion,
// which also means a following finally block is unreachable.
func (c *caseCompletion) hasCompletion() bool {
  return c.normal || c.returns || c.throws || len(c.breaks) > 0 || len(c.continues) > 0
}

// completionAnalysis computes how statements can complete. exits, when set,
// names statements that end the function in a way the syntax does not tell.
type completionAnalysis struct {
  exits func(stmt *shimast.Node) bool
}

func statementListCompletion(stmts []*shimast.Node) caseCompletion {
  return completionAnalysis{}.list(stmts)
}

func statementCompletion(stmt *shimast.Node, labels []string) caseCompletion {
  return completionAnalysis{}.statement(stmt, labels)
}

// list runs the completion analysis over a statement
// list executed in order. Once a statement cannot complete normally the
// remainder of the list is unreachable: it neither restores normal
// completion nor contributes escapes (an unreachable `break` can never
// execute, matching ESLint's unreachable-segment tracking).
func (a completionAnalysis) list(stmts []*shimast.Node) caseCompletion {
  out := caseCompletion{normal: true}
  for _, stmt := range stmts {
    if !out.normal {
      break
    }
    r := a.statement(stmt, nil)
    out.mergeAbrupt(r)
    out.normal = r.normal
  }
  return out
}

// statement computes how a single statement can complete.
// `labels` carries the label names bound to this statement by directly
// wrapping labeled statements, so loops can absorb `continue L` / `break L`
// aimed at themselves. Evaluated expressions are inspected for throwable
// nodes and abrupt generator resumptions; nested function, class-field, and
// static-block code paths remain isolated from the enclosing case.
func (a completionAnalysis) statement(stmt *shimast.Node, labels []string) caseCompletion {
  if a.exits != nil && a.exits(stmt) {
    expression := executableNodeCompletion(stmt)
    return caseCompletion{returns: true, throws: expression.throws}
  }
  switch stmt.Kind {
  case shimast.KindReturnStatement:
    expression := executableNodeCompletion(stmt.Expression())
    return caseCompletion{returns: true, returnsNothing: stmt.Expression() == nil, throws: expression.throws}
  case shimast.KindThrowStatement:
    // Evaluating the operand may throw first, and the statement itself
    // always produces a throw completion. Both reach the same catch edge.
    expression := executableNodeCompletion(stmt.Expression())
    return caseCompletion{returns: expression.returns, throws: true}
  case shimast.KindBreakStatement:
    out := caseCompletion{}
    out.addBreak(identifierText(stmt.AsBreakStatement().Label))
    return out
  case shimast.KindContinueStatement:
    out := caseCompletion{}
    out.addContinue(identifierText(stmt.AsContinueStatement().Label))
    return out
  case shimast.KindBlock:
    return a.list(stmt.Statements())
  case shimast.KindIfStatement:
    return a.branch(stmt.AsIfStatement())
  case shimast.KindLabeledStatement:
    return a.labeled(stmt.AsLabeledStatement(), labels)
  case shimast.KindWhileStatement:
    s := stmt.AsWhileStatement()
    constTrue, constFalse := literalTruthiness(s.Expression)
    return a.loop(
      s.Statement,
      labels,
      constTrue,
      constFalse,
      false,
      executableNodeCompletion(s.Expression),
      expressionCompletion{},
    )
  case shimast.KindDoStatement:
    s := stmt.AsDoStatement()
    constTrue, constFalse := literalTruthiness(s.Expression)
    return a.loop(
      s.Statement,
      labels,
      constTrue,
      constFalse,
      true,
      executableNodeCompletion(s.Expression),
      expressionCompletion{},
    )
  case shimast.KindForStatement:
    s := stmt.AsForStatement()
    constTrue, constFalse := literalTruthiness(s.Condition)
    if s.Condition == nil {
      // `for (;;)` loops forever unless something breaks out.
      constTrue, constFalse = true, false
    }
    out := a.loop(
      s.Statement,
      labels,
      constTrue,
      constFalse,
      false,
      executableNodeCompletion(s.Condition),
      executableNodeCompletion(s.Incrementor),
    )
    mergeExpressionCompletion(&out, executableNodeCompletion(s.Initializer))
    return out
  case shimast.KindForInStatement, shimast.KindForOfStatement:
    // The iterated collection may be empty, so the loop always offers
    // normal completion — identical to a non-constant loop test.
    s := stmt.AsForInOrOfStatement()
    out := a.loop(
      s.Statement,
      labels,
      false,
      false,
      false,
      expressionCompletion{},
      expressionCompletion{},
    )
    mergeExpressionCompletion(&out, executableNodeCompletion(s.Initializer))
    mergeExpressionCompletion(&out, executableNodeCompletion(s.Expression))
    return out
  case shimast.KindSwitchStatement:
    return a.switched(stmt.AsSwitchStatement())
  case shimast.KindTryStatement:
    return a.protected(stmt.AsTryStatement())
  case shimast.KindWithStatement:
    s := stmt.AsWithStatement()
    out := a.statement(s.Statement, nil)
    mergeExpressionCompletion(&out, executableNodeCompletion(s.Expression))
    return out
  default:
    // Leaf statements complete normally, but their evaluated expressions
    // can still enter an enclosing catch. The walker excludes type syntax
    // and nested function/class execution contexts.
    expression := executableNodeCompletion(stmt)
    return caseCompletion{normal: true, returns: expression.returns, throws: expression.throws}
  }
}

// branch: an `if` without `else` can always complete normally (the
// condition may be false); with an `else`, normal completion requires at
// least one branch to complete normally. Conditions are not constant-
// folded, matching ESLint's code path analysis which folds only loop
// tests.
func (a completionAnalysis) branch(s *shimast.IfStatement) caseCompletion {
  then := a.statement(s.ThenStatement, nil)
  expression := executableNodeCompletion(s.Expression)
  if s.ElseStatement == nil {
    then.normal = true
    mergeExpressionCompletion(&then, expression)
    return then
  }
  els := a.statement(s.ElseStatement, nil)
  out := caseCompletion{
    normal:  then.normal || els.normal,
    returns: expression.returns,
    throws:  expression.throws,
  }
  out.mergeAbrupt(then)
  out.mergeAbrupt(els)
  return out
}

// labeled: `L: stmt` completes normally when the body does, or
// when a `break L` escapes the body (control resumes right after the
// labeled statement). The label is added to the body's label set so a
// directly-labeled loop can absorb `continue L` itself.
func (a completionAnalysis) labeled(s *shimast.LabeledStatement, labels []string) caseCompletion {
  name := identifierText(s.Label)
  inner := a.statement(s.Statement, append(labels, name))
  if inner.hasBreak(name) {
    inner.normal = true
  }
  inner.removeBreak(name)
  inner.removeContinue(name)
  return inner
}

// loop is the shared engine for `while`, `do/while`, `for`,
// `for-in`, and `for-of` bodies. Loop tests are constant-folded only for
// simple literals (`true`, `1`, `"x"`, `null`, …), matching ESLint's
// `getBooleanValueIfSimpleConstant`. The loop absorbs unlabeled breaks
// and continues plus the labeled forms naming the loop itself (via
// `labels`); everything else escapes to the enclosing construct.
func (a completionAnalysis) loop(
  body *shimast.Node,
  labels []string,
  constTrue, constFalse, isDoWhile bool,
  test, increment expressionCompletion,
) caseCompletion {
  if constFalse && !isDoWhile {
    // The body never runs, so nothing inside it (including breaks) can
    // execute. The test is still evaluated once before normal completion.
    return caseCompletion{normal: true, returns: test.returns, throws: test.throws}
  }
  r := a.statement(body, nil)
  exitByBreak := r.hasBreak("")
  iterationEnds := r.normal || r.hasContinue("")
  for _, l := range labels {
    exitByBreak = exitByBreak || r.hasBreak(l)
    iterationEnds = iterationEnds || r.hasContinue(l)
  }
  if !isDoWhile || iterationEnds {
    // while/for tests run before the first iteration. A do/while test is
    // reachable only when the body reaches the iteration boundary.
    mergeExpressionCompletion(&r, test)
  }
  if iterationEnds {
    mergeExpressionCompletion(&r, increment)
  }
  var normal bool
  switch {
  case constTrue:
    // Infinite loop: only a break reaches the code after it.
    normal = exitByBreak
  case isDoWhile:
    // The body runs at least once; afterwards the test can fail.
    normal = exitByBreak || iterationEnds
  default:
    // The test may fail before the first iteration.
    normal = true
  }
  r.removeBreak("")
  r.removeContinue("")
  for _, l := range labels {
    r.removeBreak(l)
    r.removeContinue(l)
  }
  r.normal = normal
  return r
}

// switched: a nested `switch` completes normally when it has no
// `default` (the discriminant may match nothing), when its final clause
// completes normally (falling off the end), or when any reachable `break`
// targets it. labeled absorbs the breaks that name the switch, and `continue`
// never targets a switch.
func (a completionAnalysis) switched(s *shimast.SwitchStatement) caseCompletion {
  discriminant := executableNodeCompletion(s.Expression)
  out := caseCompletion{normal: true, returns: discriminant.returns, throws: discriminant.throws}
  clauses := s.CaseBlock.AsCaseBlock().Clauses.Nodes
  if len(clauses) == 0 {
    return out
  }
  hasDefault := false
  exitByBreak := false
  lastNormal := false
  out.normal = false
  for i, clauseNode := range clauses {
    if clauseNode.Kind == shimast.KindDefaultClause {
      hasDefault = true
    }
    if clauseNode.Kind == shimast.KindCaseClause {
      mergeExpressionCompletion(&out, executableNodeCompletion(clauseNode.AsCaseClause().Expression))
    }
    r := a.list(clauseNode.CaseOrDefaultClauseData().Statements.Nodes)
    exitByBreak = exitByBreak || r.hasBreak("")
    if i == len(clauses)-1 {
      lastNormal = r.normal
    }
    out.mergeAbrupt(r)
  }
  out.removeBreak("")
  out.normal = !hasDefault || lastNormal || exitByBreak
  return out
}

// protected composes normal, return, throw, break, and continue paths.
// A catch contributes only when the protected block has a reachable throw
// edge. A reachable finally runs for every completion from try/catch; its
// abrupt completions override the incoming completion, while an ordinary
// finally path preserves it.
func (a completionAnalysis) protected(s *shimast.TryStatement) caseCompletion {
  tryC := a.list(s.TryBlock.Statements())
  main := tryC
  if s.CatchClause != nil && tryC.throws {
    // The catch consumes every throw from the protected block and replaces
    // those paths with the catch block's possible completions.
    clause := s.CatchClause.AsCatchClause()
    catchC := a.list(clause.Block.Statements())
    mergeExpressionCompletion(&catchC, executableNodeCompletion(clause.VariableDeclaration))
    main.throws = false
    main.normal = tryC.normal || catchC.normal
    main.mergeAbrupt(catchC)
  }
  if s.FinallyBlock == nil {
    return main
  }
  if !main.hasCompletion() {
    // No path leaves the protected region (for example, a closed infinite
    // loop), so execution never enters the finally block.
    return caseCompletion{}
  }
  finallyC := a.list(s.FinallyBlock.Statements())
  out := caseCompletion{}
  if finallyC.normal {
    out.mergeAbrupt(main)
  }
  out.mergeAbrupt(finallyC)
  out.normal = main.normal && finallyC.normal
  return out
}

// executableNodeCompletion mirrors ESLint's expression-level code-path
// effects. A reachable value-reference identifier, member access, call,
// import call, construction, or abrupt yield resumption can enter the nearest
// catch. Type syntax and separately analyzed function/class execution contexts
// never leak abrupt paths into the enclosing statement.
func executableNodeCompletion(node *shimast.Node) expressionCompletion {
  if node == nil {
    return expressionCompletion{}
  }
  if noFallthroughNodeIsJSXTagName(node) {
    return expressionCompletion{}
  }
  if node.Kind == shimast.KindExpressionWithTypeArguments {
    // The `implements` clause of a class names types.
    if node.Parent.Kind == shimast.KindHeritageClause &&
      node.Parent.AsHeritageClause().Token != shimast.KindExtendsKeyword {
      return expressionCompletion{}
    }
    return executableNodeCompletion(node.Expression())
  }
  if node.Kind >= shimast.KindFirstTypeNode && node.Kind <= shimast.KindLastTypeNode {
    return expressionCompletion{}
  }
  switch node.Kind {
  case shimast.KindFunctionDeclaration,
    shimast.KindFunctionExpression,
    shimast.KindArrowFunction,
    shimast.KindClassStaticBlockDeclaration,
    shimast.KindInterfaceDeclaration,
    shimast.KindTypeAliasDeclaration,
    shimast.KindJsxNamespacedName:
    return expressionCompletion{}
  case shimast.KindMethodDeclaration,
    shimast.KindConstructor,
    shimast.KindGetAccessor,
    shimast.KindSetAccessor,
    shimast.KindPropertyDeclaration:
    return classElementHeaderCompletion(node)
  case shimast.KindIdentifier:
    return expressionCompletion{throws: noFallthroughIdentifierIsReference(node)}
  case shimast.KindYieldExpression:
    expression := expressionCompletion{returns: true, throws: true}
    node.ForEachChild(func(child *shimast.Node) bool {
      expression.merge(executableNodeCompletion(child))
      return expression.returns && expression.throws
    })
    return expression
  case shimast.KindPropertyAccessExpression,
    shimast.KindElementAccessExpression,
    shimast.KindCallExpression,
    shimast.KindNewExpression:
    expression := expressionCompletion{throws: true}
    node.ForEachChild(func(child *shimast.Node) bool {
      expression.merge(executableNodeCompletion(child))
      return expression.returns && expression.throws
    })
    return expression
  }
  expression := expressionCompletion{}
  node.ForEachChild(func(child *shimast.Node) bool {
    expression.merge(executableNodeCompletion(child))
    return expression.returns && expression.throws
  })
  return expression
}

func mergeExpressionCompletion(completion *caseCompletion, expression expressionCompletion) {
  completion.returns = completion.returns || expression.returns
  completion.throws = completion.throws || expression.throws
}

// classElementHeaderCompletion keeps class member bodies and field
// initializers in their own code paths while retaining immediately evaluated
// decorators and computed property names in the enclosing class evaluation.
func classElementHeaderCompletion(node *shimast.Node) expressionCompletion {
  completion := expressionCompletion{}
  if modifiers := node.Modifiers(); modifiers != nil {
    for _, modifier := range modifiers.Nodes {
      completion.merge(executableNodeCompletion(modifier))
    }
  }
  completion.merge(executableNodeCompletion(node.Name()))
  return completion
}

// noFallthroughIdentifierIsReference excludes declaration names and property
// names. Every remaining identifier is a value read,
// matching the first-throwable-node rule used by ESLint inside try blocks.
func noFallthroughIdentifierIsReference(node *shimast.Node) bool {
  parent := node.Parent
  switch parent.Kind {
  case shimast.KindJsxAttribute,
    shimast.KindImportClause,
    shimast.KindImportSpecifier,
    shimast.KindNamespaceImport,
    shimast.KindCatchClause:
    return false
  case shimast.KindArrayLiteralExpression:
    return !isDestructuringAssignmentTarget(parent)
  case shimast.KindSpreadElement, shimast.KindSpreadAssignment:
    return !isDestructuringAssignmentTarget(parent)
  case shimast.KindBindingElement:
    element := parent.AsBindingElement()
    if element.Name() == node && element.Initializer == nil {
      return element.DotDotDotToken == nil && parent.Parent.Kind == shimast.KindObjectBindingPattern
    }
    return element.PropertyName != node
  case shimast.KindPropertyAccessExpression,
    shimast.KindPropertyAssignment,
    shimast.KindVariableDeclaration,
    shimast.KindParameter,
    shimast.KindFunctionDeclaration,
    shimast.KindFunctionExpression,
    shimast.KindClassDeclaration,
    shimast.KindClassExpression,
    shimast.KindMethodDeclaration,
    shimast.KindPropertyDeclaration,
    shimast.KindGetAccessor,
    shimast.KindSetAccessor,
    shimast.KindEnumDeclaration,
    shimast.KindEnumMember,
    shimast.KindModuleDeclaration:
    return parent.Name() != node
  }
  return true
}

// noFallthroughNodeIsJSXTagName excludes JSX tag names from Identifier and
// MemberExpression throw heuristics. ESTree represents them as JSXIdentifier /
// JSXMemberExpression rather than runtime Identifier / MemberExpression nodes;
// evaluated attribute and child expressions remain traversable.
func noFallthroughNodeIsJSXTagName(node *shimast.Node) bool {
  current := node
  for current.Parent.Kind == shimast.KindPropertyAccessExpression {
    current = current.Parent
  }
  switch current.Parent.Kind {
  case shimast.KindJsxOpeningElement,
    shimast.KindJsxSelfClosingElement,
    shimast.KindJsxClosingElement:
    return current.Parent.TagName() == current
  default:
    return false
  }
}

// literalTruthiness folds a loop test into a constant when it is a simple
// literal, mirroring ESLint's `getBooleanValueIfSimpleConstant` (ESTree
// `Literal` nodes only — template literals and negations are NOT folded).
// Returns (false, false) for non-literal or unparseable expressions.
func literalTruthiness(expr *shimast.Node) (constTrue, constFalse bool) {
  expr = stripParens(expr)
  if expr == nil {
    return false, false
  }
  switch expr.Kind {
  case shimast.KindTrueKeyword:
    return true, false
  case shimast.KindFalseKeyword, shimast.KindNullKeyword:
    return false, true
  case shimast.KindRegularExpressionLiteral:
    return true, false
  case shimast.KindStringLiteral:
    return expr.Text() != "", expr.Text() == ""
  case shimast.KindNumericLiteral:
    if value, err := strconv.ParseFloat(expr.Text(), 64); err == nil {
      return value != 0, value == 0
    }
  case shimast.KindBigIntLiteral:
    // The scanner writes binary and octal literals as decimal ones, so any of
    // these characters is a digit.
    nonZero := strings.ContainsAny(expr.Text(), "123456789abcdefABCDEF")
    return nonZero, !nonZero
  }
  return false, false
}

func init() {
  Register(noFallthrough{})
}
