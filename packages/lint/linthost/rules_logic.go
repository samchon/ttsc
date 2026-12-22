// Correctness and equality rules — a focused set from ESLint's "Possible
// Problems" and "Suggestions" categories that catch logic errors rather than
// style issues: redundant boolean casts, unsafe negations, loose equality,
// NaN comparisons, constant conditions, and assignment-in-condition.
// Boolean constructor calls require checker-owned binding identity; the
// remaining rules operate on syntax.
package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

// noExtraBooleanCast: `if (!!x)`, `if (Boolean(x))`, `Boolean(!!x)` —
// the conversion is implicit in a boolean context.
// https://eslint.org/docs/latest/rules/no-extra-boolean-cast
type noExtraBooleanCast struct{}

func (noExtraBooleanCast) Name() string           { return "no-extra-boolean-cast" }
func (noExtraBooleanCast) NeedsTypeChecker() bool { return true }
func (noExtraBooleanCast) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression, shimast.KindPrefixUnaryExpression}
}
func (noExtraBooleanCast) Check(ctx *Context, node *shimast.Node) {
  switch node.Kind {
  case shimast.KindCallExpression:
    call := node.AsCallExpression()
    if call == nil {
      return
    }
    if !isGlobalBooleanConverter(ctx, call.Expression) {
      return
    }
    if call.QuestionDotToken != nil {
      return
    }
    if !isInBooleanContext(node) && !isBooleanCallArgument(ctx, node) {
      return
    }
    message := "Redundant Boolean call."
    // Only autofix when there is exactly one positional argument: zero
    // arguments produce `undefined → false`, and multi-arg calls signal the
    // author may be passing through an unrelated value as the second slot.
    // Spread arguments hide the runtime shape, so skip those as well.
    if call.Arguments == nil || len(call.Arguments.Nodes) != 1 {
      ctx.Report(node, message)
      return
    }
    arg := call.Arguments.Nodes[0]
    if arg == nil || arg.Kind == shimast.KindSpreadElement {
      ctx.Report(node, message)
      return
    }
    reportBooleanCastFix(ctx, node, arg, message)
  case shimast.KindPrefixUnaryExpression:
    outer := node.AsPrefixUnaryExpression()
    if outer == nil || outer.Operator != shimast.KindExclamationToken {
      return
    }
    operand := stripParens(outer.Operand)
    if operand == nil || operand.Kind != shimast.KindPrefixUnaryExpression {
      return
    }
    inner := operand.AsPrefixUnaryExpression()
    if inner == nil || inner.Operator != shimast.KindExclamationToken {
      return
    }
    if !isInBooleanContext(node) && !isBooleanCallArgument(ctx, node) {
      return
    }
    message := "Redundant double negation."
    reportBooleanCastFix(ctx, node, inner.Operand, message)
  }
}

// isGlobalBooleanConverter distinguishes the built-in truthiness conversion
// from lexical converters with the same name. Script-level runtime declarations
// can merge into the global table, so they must be refused even when the symbols
// compare equal. Type-only declarations do not replace the global value.
func isGlobalBooleanConverter(ctx *Context, callee *shimast.Node) bool {
  if ctx == nil || ctx.Checker == nil || identifierText(callee) != "Boolean" {
    return false
  }
  // Binding retains this file's own runtime declaration even when a duplicate
  // global declaration is omitted from the checker's merged global symbol.
  if ctx.File != nil {
    if local := ctx.File.AsNode().Locals().Get("Boolean"); local != nil && shimast.SymbolFlagsOf(local)&shimast.SymbolFlagsValue != 0 {
      return false
    }
  }
  resolved := ctx.Checker.GetSymbolAtLocation(callee)
  global := ctx.Checker.GetGlobalSymbol("Boolean", shimast.SymbolFlagsValue, nil)
  if resolved == nil || global == nil ||
    ctx.Checker.GetMergedSymbol(resolved) != ctx.Checker.GetMergedSymbol(global) {
    return false
  }
  for _, declaration := range shimast.SymbolDeclarationsOf(ctx.Checker.GetMergedSymbol(resolved)) {
    if declaration == nil {
      continue
    }
    file := shimast.GetSourceFileOfNode(declaration)
    if file != nil && !file.IsDeclarationFile {
      switch declaration.Kind {
      case shimast.KindVariableDeclaration, shimast.KindBindingElement,
        shimast.KindFunctionDeclaration, shimast.KindClassDeclaration,
        shimast.KindEnumDeclaration, shimast.KindModuleDeclaration,
        shimast.KindImportEqualsDeclaration:
        return false
      }
    }
  }
  return true
}

// reportBooleanCastFix reports a redundant boolean cast covering `node` and,
// when safe, attaches the autofix that splices the inner expression's source
// text over the whole cast. Two hazards can make the raw splice unsafe, and
// both mirror upstream ESLint's fixer (#362):
//
//   - Precedence. In the two expression-level boolean contexts the rule
//     accepts — `!` operand and ternary condition — a replacement that binds
//     no tighter than the context re-associates: `!Boolean(a && b)` spliced
//     bare becomes `!a && b`, which is `(!a) && b`. The replacement is
//     wrapped in parentheses when the inner expression's precedence is at or
//     below the context's floor. Statement conditions (`if`/`while`/`do`/
//     `for`) need no wrap: the statement's own parentheses contain the
//     result, as do explicit parentheses around the cast itself.
//   - Comments. The splice keeps only the inner expression's text, so a
//     comment anywhere else in the replaced span (`!Boolean(/* why */ ok)`)
//     would be silently deleted. Imposing that loss is unacceptable, so the
//     same edit is offered as an opt-in suggestion instead: the author sees
//     the title, chooses it, and reviews the result.
//
// A cast that begins a statement holds its place there. Where the operand
// would read as part of the line before, a block or a declaration, the rule
// reports alone (#2372).
func reportBooleanCastFix(ctx *Context, node, inner *shimast.Node, message string) {
  if inner == nil {
    ctx.Report(node, message)
    return
  }
  src := ctx.File.Text()
  keepStart := shimscanner.SkipTrivia(src, inner.Pos())
  keepEnd := inner.End()
  if keepStart < 0 || keepStart >= keepEnd || keepEnd > len(src) {
    ctx.Report(node, message)
    return
  }
  editPos := shimscanner.SkipTrivia(src, node.Pos())
  if editPos < 0 || editPos >= node.End() || node.End() > len(src) {
    ctx.Report(node, message)
    return
  }
  text := src[keepStart:keepEnd]
  if floor, bounded := booleanContextPrecedenceFloor(node); bounded &&
    shimast.GetExpressionPrecedence(inner) <= floor {
    text = "(" + text + ")"
  }
  if spliceChangesStatementStart(src, node, editPos, text) {
    ctx.Report(node, message)
    return
  }
  edit := TextEdit{Pos: editPos, End: node.End(), Text: spliceText(src, editPos, node.End(), text)}
  if hasCommentBetween(src, editPos, keepStart) ||
    hasCommentBetween(src, keepEnd, node.End()) {
    ctx.ReportSuggestion(
      node,
      message,
      "Remove the redundant cast, discarding the comment inside it.",
      edit,
    )
    return
  }
  ctx.ReportFix(node, message, edit)
}

// booleanContextPrecedenceFloor returns the precedence at or below which a
// replacement spliced over `node` re-associates with its surroundings, and
// whether such a floor applies at all.
//
// Only the two expression-level boolean contexts are bounded: an `!` operand
// must bind tighter than a unary expression (`!(a && b)`, and the grammar
// even rejects `!x ** 2` outright), and a ternary condition must bind
// tighter than the conditional itself (`(x = f()) ? a : b`,
// `(a ? b : c) ? x : y`). The statement conditions `isInBooleanContext`
// accepts are unbounded — their mandatory parentheses already contain the
// replacement — and so is a cast explicitly wrapped in parentheses, because
// the direct parent is then the ParenthesizedExpression, not the `!` or
// ternary beyond it.
func booleanContextPrecedenceFloor(node *shimast.Node) (shimast.OperatorPrecedence, bool) {
  parent := node.Parent
  if parent == nil {
    return shimast.OperatorPrecedenceInvalid, false
  }
  switch parent.Kind {
  case shimast.KindPrefixUnaryExpression:
    prefix := parent.AsPrefixUnaryExpression()
    if prefix != nil && prefix.Operator == shimast.KindExclamationToken {
      return shimast.OperatorPrecedenceUnary, true
    }
  case shimast.KindConditionalExpression:
    cond := parent.AsConditionalExpression()
    if cond != nil && cond.Condition == node {
      return shimast.OperatorPrecedenceConditional, true
    }
  }
  return shimast.OperatorPrecedenceInvalid, false
}

// isInBooleanContext walks up the parent chain to determine whether the
// expression's value is consumed as a boolean (test of an if/while/for/
// ternary, or operand of `!`).
func isInBooleanContext(node *shimast.Node) bool {
  parent := node.Parent
  for parent != nil && parent.Kind == shimast.KindParenthesizedExpression {
    parent = parent.Parent
  }
  if parent == nil {
    return false
  }
  switch parent.Kind {
  case shimast.KindIfStatement:
    return parent.AsIfStatement().Expression == skipParents(node)
  case shimast.KindWhileStatement:
    return parent.AsWhileStatement().Expression == skipParents(node)
  case shimast.KindDoStatement:
    return parent.AsDoStatement().Expression == skipParents(node)
  case shimast.KindForStatement:
    return parent.AsForStatement().Condition == skipParents(node)
  case shimast.KindConditionalExpression:
    return parent.AsConditionalExpression().Condition == skipParents(node)
  case shimast.KindPrefixUnaryExpression:
    return parent.AsPrefixUnaryExpression().Operator == shimast.KindExclamationToken
  }
  return false
}

// isBooleanCallArgument reports whether `node` is the first argument of a
// built-in `Boolean(...)` call or `new Boolean(...)`. A shadowed converter can
// observe the difference between a boolean argument and its original value.
func isBooleanCallArgument(ctx *Context, node *shimast.Node) bool {
  outer := skipParents(node)
  if outer == nil || outer.Parent == nil {
    return false
  }
  parent := outer.Parent
  var callee *shimast.Node
  var arguments *shimast.NodeList
  switch parent.Kind {
  case shimast.KindCallExpression:
    if call := parent.AsCallExpression(); call != nil {
      callee, arguments = call.Expression, call.Arguments
    }
  case shimast.KindNewExpression:
    if construct := parent.AsNewExpression(); construct != nil {
      callee, arguments = construct.Expression, construct.Arguments
    }
  default:
    return false
  }
  return isGlobalBooleanConverter(ctx, callee) && arguments != nil &&
    len(arguments.Nodes) > 0 && arguments.Nodes[0] == outer
}

// skipParents walks up through any wrapping ParenthesizedExpression nodes and
// returns the outermost parenthesized wrapper. This is the inverse of
// stripParens: where stripParens descends into the canonical inner expression,
// skipParents climbs up to the outermost paren so that structural parent
// comparisons (e.g. "is this expression the test of an if?") resolve against
// the node the parser actually attached as a child, not the inner form.
func skipParents(node *shimast.Node) *shimast.Node {
  for node != nil && node.Parent != nil && node.Parent.Kind == shimast.KindParenthesizedExpression {
    node = node.Parent
  }
  return node
}

// noUnsafeNegation: `!a in b` and `!a instanceof b` — the parser
// applies the negation to `a`, not to the whole comparison.
// https://eslint.org/docs/latest/rules/no-unsafe-negation
type noUnsafeNegation struct{}

func (noUnsafeNegation) Name() string           { return "no-unsafe-negation" }
func (noUnsafeNegation) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindBinaryExpression} }
func (noUnsafeNegation) Check(ctx *Context, node *shimast.Node) {
  expr := node.AsBinaryExpression()
  if expr == nil || expr.OperatorToken == nil {
    return
  }
  switch expr.OperatorToken.Kind {
  case shimast.KindInKeyword, shimast.KindInstanceOfKeyword:
  default:
    return
  }
  if expr.Left == nil || expr.Left.Kind != shimast.KindPrefixUnaryExpression {
    return
  }
  prefix := expr.Left.AsPrefixUnaryExpression()
  if prefix == nil || prefix.Operator != shimast.KindExclamationToken {
    return
  }
  ctx.Report(node, "Unexpected negating the left operand of a relational operator.")
}

// eqeqeq: enforce `===` / `!==`. Default mode matches ESLint's `always`
// preset — no exceptions for null comparison.
// https://eslint.org/docs/latest/rules/eqeqeq
type eqeqeq struct{}

func (eqeqeq) Name() string           { return "eqeqeq" }
func (eqeqeq) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindBinaryExpression} }
func (eqeqeq) Check(ctx *Context, node *shimast.Node) {
  expr := node.AsBinaryExpression()
  if expr == nil || expr.OperatorToken == nil {
    return
  }
  switch expr.OperatorToken.Kind {
  case shimast.KindEqualsEqualsToken:
    reportEqeqeq(ctx, expr.OperatorToken, expr, "Expected '===' and instead saw '=='.", "===")
  case shimast.KindExclamationEqualsToken:
    reportEqeqeq(ctx, expr.OperatorToken, expr, "Expected '!==' and instead saw '!='.", "!==")
  }
}

// reportEqeqeq reports the loose operator and rewrites it to `replacement`.
// The rewrite is imposed only when `isEqeqeqAutoFixSafe` proves both operands
// share a type, because tightening a genuinely mixed-type comparison changes
// what the program computes. That is a judgement only the author can make, so
// the same edit is still offered as an opt-in suggestion whose title names the
// behavior change rather than being discarded.
func reportEqeqeq(ctx *Context, operator *shimast.Node, expr *shimast.BinaryExpression, message, replacement string) {
  pos, end := tokenRange(ctx.File, operator)
  if pos < 0 {
    pos, end = operator.Pos(), operator.End()
  }
  edit := TextEdit{Pos: pos, End: end, Text: replacement}
  if isEqeqeqAutoFixSafe(expr) {
    ctx.ReportRangeFix(pos, end, message, edit)
    return
  }
  ctx.ReportRangeSuggestion(
    pos,
    end,
    message,
    "Replace with `"+replacement+"`, which changes the result when the operands differ in type.",
    edit,
  )
}

func isEqeqeqAutoFixSafe(expr *shimast.BinaryExpression) bool {
  if expr == nil {
    return false
  }
  left := stripParens(expr.Left)
  right := stripParens(expr.Right)
  if left == nil || right == nil {
    return false
  }
  leftKind := comparableLiteralKind(left)
  return leftKind != "" && leftKind == comparableLiteralKind(right)
}

func comparableLiteralKind(node *shimast.Node) string {
  if node == nil {
    return ""
  }
  switch node.Kind {
  case shimast.KindStringLiteral, shimast.KindTypeOfExpression:
    return "string"
  case shimast.KindNumericLiteral:
    return "number"
  case shimast.KindBigIntLiteral:
    return "bigint"
  case shimast.KindTrueKeyword, shimast.KindFalseKeyword:
    return "boolean"
  case shimast.KindNullKeyword:
    return "object"
  }
  return ""
}

// useIsNaN: `x === NaN` is always false. Use `Number.isNaN(x)`. A switch
// compares the same way, so `switch (NaN)` and `case NaN` never match.
// https://eslint.org/docs/latest/rules/use-isnan
type useIsNaN struct{}

func (useIsNaN) Name() string { return "use-isnan" }
func (useIsNaN) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindBinaryExpression, shimast.KindSwitchStatement, shimast.KindCaseClause}
}
func (useIsNaN) Check(ctx *Context, node *shimast.Node) {
  switch node.Kind {
  case shimast.KindSwitchStatement:
    if statement := node.AsSwitchStatement(); isNaNReference(ctx, statement.Expression) {
      ctx.Report(statement.Expression, "'switch(NaN)' can never match a case clause. Use Number.isNaN instead of the switch.")
    }
    return
  case shimast.KindCaseClause:
    if clause := node.AsCaseClause(); isNaNReference(ctx, clause.Expression) {
      ctx.Report(clause.Expression, "'case NaN' can never match. Use Number.isNaN before the switch.")
    }
    return
  }
  expr := node.AsBinaryExpression()
  if expr == nil || expr.OperatorToken == nil {
    return
  }
  if !isComparisonOperator(expr.OperatorToken.Kind) {
    return
  }
  if isNaNReference(ctx, expr.Left) || isNaNReference(ctx, expr.Right) {
    ctx.Report(node, "Use the isNaN function to compare with NaN.")
  }
}

// isNaNReference reports whether node is the global `NaN` or `Number.NaN`.
func isNaNReference(ctx *Context, node *shimast.Node) bool {
  return readsGlobal(ctx, node, "NaN") != "" || readsGlobalMember(ctx, node, "Number", "NaN")
}

// validTypeof: typeof expressions can only be compared to known type
// strings. Catches `typeof x === "stirng"`. Scoped to the four equality
// operators, like ESLint's own OPERATORS set — a relational comparison such as
// `typeof x < "m"` orders two strings rather than naming a type.
// https://eslint.org/docs/latest/rules/valid-typeof
type validTypeof struct{}

func (validTypeof) Name() string           { return "valid-typeof" }
func (validTypeof) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindBinaryExpression} }
func (validTypeof) Check(ctx *Context, node *shimast.Node) {
  expr := node.AsBinaryExpression()
  if expr == nil || expr.OperatorToken == nil {
    return
  }
  if !isEqualityOperator(expr.OperatorToken.Kind) {
    return
  }
  left := stripParens(expr.Left)
  right := stripParens(expr.Right)
  var literal *shimast.Node
  if left != nil && left.Kind == shimast.KindTypeOfExpression {
    literal = right
  } else if right != nil && right.Kind == shimast.KindTypeOfExpression {
    literal = left
  } else {
    return
  }
  if literal == nil {
    return
  }
  // `typeof x === undefined` compares a type name with the value undefined, so
  // the identifier can never match; ESLint reports it as an invalid value.
  if identifierText(literal) == "undefined" {
    ctx.Report(literal, "Invalid typeof comparison value.")
    return
  }
  if isStringLikeLiteral(literal) && !isValidTypeofString(stringLiteralText(literal)) {
    ctx.Report(literal, "Invalid typeof comparison value.")
  }
}

func isValidTypeofString(value string) bool {
  switch value {
  case "undefined", "object", "boolean", "number", "string", "function", "symbol", "bigint":
    return true
  }
  return false
}

// noCompareNegZero: `x === -0`. Comparison ignores the sign — use
// `Object.is(x, -0)` if you really mean it.
// https://eslint.org/docs/latest/rules/no-compare-neg-zero
type noCompareNegZero struct{}

func (noCompareNegZero) Name() string           { return "no-compare-neg-zero" }
func (noCompareNegZero) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindBinaryExpression} }
func (noCompareNegZero) Check(ctx *Context, node *shimast.Node) {
  expr := node.AsBinaryExpression()
  if expr == nil || expr.OperatorToken == nil {
    return
  }
  if !isComparisonOperator(expr.OperatorToken.Kind) {
    return
  }
  if isNegZero(stripParens(expr.Left)) || isNegZero(stripParens(expr.Right)) {
    ctx.Report(node, "Do not use the '-0' literal in comparisons.")
  }
}

func isNegZero(node *shimast.Node) bool {
  if node == nil || node.Kind != shimast.KindPrefixUnaryExpression {
    return false
  }
  prefix := node.AsPrefixUnaryExpression()
  if prefix == nil || prefix.Operator != shimast.KindMinusToken || prefix.Operand == nil {
    return false
  }
  return numericLiteralText(prefix.Operand) == "0"
}

// noCondAssign: `if (a = b)` is almost always a typo for `if (a == b)`.
// Default mode matches ESLint's `except-parens`: one more pair of `( )` than
// the syntax needs silences the rule.
// https://eslint.org/docs/latest/rules/no-cond-assign
type noCondAssign struct{}

func (noCondAssign) Name() string { return "no-cond-assign" }
func (noCondAssign) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindIfStatement,
    shimast.KindWhileStatement,
    shimast.KindDoStatement,
    shimast.KindForStatement,
    shimast.KindConditionalExpression,
  }
}
func (noCondAssign) Check(ctx *Context, node *shimast.Node) {
  var test *shimast.Node
  switch node.Kind {
  case shimast.KindIfStatement:
    test = node.AsIfStatement().Expression
  case shimast.KindWhileStatement:
    test = node.AsWhileStatement().Expression
  case shimast.KindDoStatement:
    test = node.AsDoStatement().Expression
  case shimast.KindForStatement:
    test = node.AsForStatement().Condition
  case shimast.KindConditionalExpression:
    // An assignment cannot stand here without its first pair.
    test = node.AsConditionalExpression().Condition
    if test != nil && test.Kind == shimast.KindParenthesizedExpression {
      test = test.AsParenthesizedExpression().Expression
    }
  }
  if test == nil {
    return
  }
  // `except-parens`: an explicitly parenthesized assignment is OK.
  if test.Kind == shimast.KindParenthesizedExpression {
    return
  }
  if isAssignmentExpression(test) {
    ctx.Report(test, "Expected a conditional expression and instead saw an assignment.")
  }
}

func isAssignmentExpression(node *shimast.Node) bool {
  if node == nil || node.Kind != shimast.KindBinaryExpression {
    return false
  }
  expr := node.AsBinaryExpression()
  if expr == nil || expr.OperatorToken == nil {
    return false
  }
  return isAssignmentOperator(expr.OperatorToken.Kind)
}

func isAssignmentOperator(kind shimast.Kind) bool {
  switch kind {
  case shimast.KindEqualsToken,
    shimast.KindPlusEqualsToken,
    shimast.KindMinusEqualsToken,
    shimast.KindAsteriskEqualsToken,
    shimast.KindAsteriskAsteriskEqualsToken,
    shimast.KindSlashEqualsToken,
    shimast.KindPercentEqualsToken,
    shimast.KindLessThanLessThanEqualsToken,
    shimast.KindGreaterThanGreaterThanEqualsToken,
    shimast.KindGreaterThanGreaterThanGreaterThanEqualsToken,
    shimast.KindAmpersandEqualsToken,
    shimast.KindBarEqualsToken,
    shimast.KindCaretEqualsToken,
    shimast.KindAmpersandAmpersandEqualsToken,
    shimast.KindBarBarEqualsToken,
    shimast.KindQuestionQuestionEqualsToken:
    return true
  }
  return false
}

// noConstantCondition: `if (true)`, `while (1)`, `if (literal)`. Often
// the result of leftover debug code or a typo.
// https://eslint.org/docs/latest/rules/no-constant-condition
type noConstantCondition struct{}

func (noConstantCondition) Name() string { return "no-constant-condition" }
func (noConstantCondition) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindIfStatement,
    shimast.KindWhileStatement,
    shimast.KindDoStatement,
    shimast.KindForStatement,
    shimast.KindConditionalExpression,
  }
}
func (noConstantCondition) Check(ctx *Context, node *shimast.Node) {
  var test *shimast.Node
  switch node.Kind {
  case shimast.KindIfStatement:
    test = node.AsIfStatement().Expression
  case shimast.KindWhileStatement:
    test = node.AsWhileStatement().Expression
  case shimast.KindDoStatement:
    test = node.AsDoStatement().Expression
  case shimast.KindForStatement:
    test = node.AsForStatement().Condition
  case shimast.KindConditionalExpression:
    test = node.AsConditionalExpression().Condition
  }
  test = stripParens(test)
  if test == nil {
    return // covers `for (;;)` — omitted condition is idiomatic.
  }
  // Allow `while (true)` since it's a common deliberate idiom.
  if node.Kind == shimast.KindWhileStatement {
    if v, ok := isLiteralBoolean(test); ok && v {
      return
    }
  }
  if isConstantExpression(ctx.File, test, true) {
    ctx.Report(test, "Unexpected constant condition.")
  }
}

// isConstantExpression reports whether node always has the same value or, for a
// condition, the same truthiness. An object is a new value each time, but it is
// always truthy. This is ESLint's `isConstant`.
func isConstantExpression(file *shimast.SourceFile, node *shimast.Node, condition bool) bool {
  node = stripParens(node)
  if node == nil {
    return false
  }
  switch node.Kind {
  case
    shimast.KindNumericLiteral,
    shimast.KindBigIntLiteral,
    shimast.KindStringLiteral,
    shimast.KindNoSubstitutionTemplateLiteral,
    shimast.KindRegularExpressionLiteral,
    shimast.KindTrueKeyword,
    shimast.KindFalseKeyword,
    shimast.KindNullKeyword,
    shimast.KindArrowFunction,
    shimast.KindFunctionExpression,
    shimast.KindVoidExpression,
    shimast.KindOmittedExpression:
    return true
  case shimast.KindIdentifier:
    return identifierText(node) == "undefined"
  case
    shimast.KindObjectLiteralExpression,
    shimast.KindClassExpression,
    shimast.KindNewExpression:
    return condition
  case shimast.KindArrayLiteralExpression:
    if condition {
      return true
    }
    for _, element := range node.AsArrayLiteralExpression().Elements.Nodes {
      if element.Kind == shimast.KindSpreadElement {
        element = element.AsSpreadElement().Expression
      }
      if !isConstantExpression(file, element, false) {
        return false
      }
    }
    return true
  case shimast.KindTemplateExpression:
    template := node.AsTemplateExpression()
    // A part with text of its own makes the whole string truthy.
    hasText := len(nodeText(file, template.Head)) > len("`${")
    constant := true
    for index, child := range template.TemplateSpans.Nodes {
      span := child.AsTemplateSpan()
      delimiters := len("}${")
      if index == len(template.TemplateSpans.Nodes)-1 {
        delimiters = len("}`")
      }
      hasText = hasText || len(nodeText(file, span.Literal)) > delimiters
      constant = constant && isConstantExpression(file, span.Expression, false)
    }
    return constant || condition && hasText
  case shimast.KindTypeOfExpression:
    return condition || isConstantExpression(file, node.AsTypeOfExpression().Expression, false)
  case shimast.KindPrefixUnaryExpression:
    prefix := node.AsPrefixUnaryExpression()
    return isConstantExpression(file, prefix.Operand, prefix.Operator == shimast.KindExclamationToken)
  case shimast.KindBinaryExpression:
    expr := node.AsBinaryExpression()
    left := func(condition bool) bool { return isConstantExpression(file, expr.Left, condition) }
    right := func(condition bool) bool { return isConstantExpression(file, expr.Right, condition) }
    switch operator := expr.OperatorToken.Kind; operator {
    case shimast.KindCommaToken, shimast.KindEqualsToken:
      return right(condition)
    case shimast.KindBarBarEqualsToken:
      return condition && decidesLogicalExpression(expr.Right, shimast.KindBarBarToken)
    case shimast.KindAmpersandAmpersandEqualsToken:
      return condition && decidesLogicalExpression(expr.Right, shimast.KindAmpersandAmpersandToken)
    case shimast.KindBarBarToken, shimast.KindAmpersandAmpersandToken, shimast.KindQuestionQuestionToken:
      // `(x || true) || y` is always truthy, but its value is that of `x`.
      return left(condition) && (right(condition) || decidesLogicalExpression(expr.Left, operator)) ||
        condition && decidesLogicalExpression(expr.Right, operator)
    case shimast.KindInKeyword:
      return false
    default:
      return !isAssignmentOperator(operator) && left(false) && right(false)
    }
  }
  return false
}

// decidesLogicalExpression reports whether an operand alone settles `||` or
// `&&`: `true` for the first, `false` or a `void` expression for the second.
func decidesLogicalExpression(node *shimast.Node, operator shimast.Kind) bool {
  node = stripParens(node)
  if node == nil {
    return false
  }
  switch node.Kind {
  case shimast.KindTrueKeyword:
    return operator == shimast.KindBarBarToken
  case shimast.KindFalseKeyword, shimast.KindVoidExpression:
    return operator == shimast.KindAmpersandAmpersandToken
  case shimast.KindBinaryExpression:
    expr := node.AsBinaryExpression()
    return expr.OperatorToken.Kind == operator &&
      (decidesLogicalExpression(expr.Left, operator) || decidesLogicalExpression(expr.Right, operator))
  }
  return false
}

func init() {
  Register(noExtraBooleanCast{})
  Register(noUnsafeNegation{})
  Register(eqeqeq{})
  Register(useIsNaN{})
  Register(validTypeof{})
  Register(noCompareNegZero{})
  Register(noCondAssign{})
  Register(noConstantCondition{})
}
