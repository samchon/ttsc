// How a statement can end: whether control reaches the text behind it, and by
// which return, throw, break or continue it leaves instead.
//
// The analysis composes blocks, `if/else`, loops, `switch`, labeled statements
// and `try/catch/finally`. Nested function bodies, class field initializers and
// static blocks keep separate code paths, so their completions do not end the
// enclosing statement; immediately evaluated class heritage and computed names
// remain visible. It stands here instead of the flow nodes of the checker: those
// need a bound Program and walks of the checker, while the rules that ask this
// read the syntax alone and so run in the parallel lane without a checker.
package linthost

import (
  "strconv"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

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

// neverCompletes reports whether control never continues after stmt.
func neverCompletes(stmt *shimast.Node) bool {
  return mayNeverComplete(stmt) && !statementCompletion(stmt, nil).normal
}

// mayNeverComplete is the cheap first question of neverCompletes. It rejects
// every statement whose form alone lets control continue, so the analysis runs
// only over the few that remain.
func mayNeverComplete(stmt *shimast.Node) bool {
  if stmt == nil {
    return false
  }
  switch stmt.Kind {
  case shimast.KindReturnStatement,
    shimast.KindThrowStatement,
    shimast.KindBreakStatement,
    shimast.KindContinueStatement:
    return true
  case shimast.KindBlock:
    for _, child := range stmt.Statements() {
      if mayNeverComplete(child) {
        return true
      }
    }
  case shimast.KindIfStatement:
    branch := stmt.AsIfStatement()
    return branch.ElseStatement != nil &&
      mayNeverComplete(branch.ThenStatement) && mayNeverComplete(branch.ElseStatement)
  case shimast.KindLabeledStatement:
    return mayNeverComplete(stmt.AsLabeledStatement().Statement)
  case shimast.KindWithStatement:
    return mayNeverComplete(stmt.AsWithStatement().Statement)
  case shimast.KindWhileStatement:
    return isConstantTrue(stmt.AsWhileStatement().Expression)
  case shimast.KindDoStatement:
    loop := stmt.AsDoStatement()
    return isConstantTrue(loop.Expression) || mayNeverComplete(loop.Statement)
  case shimast.KindForStatement:
    condition := stmt.AsForStatement().Condition
    return condition == nil || isConstantTrue(condition)
  case shimast.KindSwitchStatement:
    if block := stmt.AsSwitchStatement().CaseBlock; block != nil && block.AsCaseBlock().Clauses != nil {
      for _, clause := range block.AsCaseBlock().Clauses.Nodes {
        if clause.Kind == shimast.KindDefaultClause {
          return true
        }
      }
    }
  case shimast.KindTryStatement:
    try := stmt.AsTryStatement()
    return mayNeverComplete(try.TryBlock) || mayNeverComplete(try.FinallyBlock)
  }
  return false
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
  if isJSXTagName(node) {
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
    return expressionCompletion{throws: isEvaluatedIdentifier(node)}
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

// isEvaluatedIdentifier excludes declaration names and property
// names. Every remaining identifier is a value read,
// matching the first-throwable-node rule used by ESLint inside try blocks.
func isEvaluatedIdentifier(node *shimast.Node) bool {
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

// isConstantTrue reports whether a loop condition is a literal that always
// holds, such as `true` or `1`.
func isConstantTrue(node *shimast.Node) bool {
  always, _ := literalTruthiness(node)
  return always
}
