// unicorn/prefer-type-error: a guard whose condition is a runtime type check
// throws to signal "wrong type", not "wrong value". JavaScript's `TypeError`
// exists for that distinction, and tooling treats the two classes differently.
//
// AST-only: visit every `IfStatement` whose branch does nothing but throw a
// `new Error(…)`. The condition must be a type check: `typeof x`, a comparison
// with one, `x instanceof Y`, `Array.isArray(x)`, the negation of a check, or
// checks alone joined by `&&` or `||`. A condition that also asks for a value
// throws for more than a wrong type. Fire on the throw.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-type-error.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornPreferTypeError struct{}

func (unicornPreferTypeError) Name() string { return "unicorn/prefer-type-error" }
func (unicornPreferTypeError) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindIfStatement}
}
func (unicornPreferTypeError) Check(ctx *Context, node *shimast.Node) {
  statement := node.AsIfStatement()
  throw := onlyStatementOf(statement.ThenStatement)
  if throw == nil || throw.Kind != shimast.KindThrowStatement {
    return
  }
  thrown := stripParens(throw.Expression())
  if thrown.Kind != shimast.KindNewExpression || readsGlobal(ctx, thrown.Expression(), "Error") == "" ||
    !unicornIsTypeCheck(ctx, statement.Expression) {
    return
  }
  ctx.Report(throw, "Throw `TypeError` (not `Error`) when the surrounding check is a runtime type check.")
}

// unicornIsTypeCheck reports whether the condition asks for the type of a value
// and for nothing else.
func unicornIsTypeCheck(ctx *Context, condition *shimast.Node) bool {
  condition = stripParens(condition)
  switch condition.Kind {
  case shimast.KindTypeOfExpression:
    return true
  case shimast.KindPrefixUnaryExpression:
    negation := condition.AsPrefixUnaryExpression()
    return negation.Operator == shimast.KindExclamationToken && unicornIsTypeCheck(ctx, negation.Operand)
  case shimast.KindCallExpression:
    return readsGlobalMember(ctx, condition.Expression(), "Array", "isArray")
  case shimast.KindBinaryExpression:
    comparison := condition.AsBinaryExpression()
    switch comparison.OperatorToken.Kind {
    case shimast.KindInstanceOfKeyword:
      return true
    case shimast.KindAmpersandAmpersandToken, shimast.KindBarBarToken:
      return unicornIsTypeCheck(ctx, comparison.Left) && unicornIsTypeCheck(ctx, comparison.Right)
    case shimast.KindEqualsEqualsEqualsToken,
      shimast.KindEqualsEqualsToken,
      shimast.KindExclamationEqualsEqualsToken,
      shimast.KindExclamationEqualsToken:
      return stripParens(comparison.Left).Kind == shimast.KindTypeOfExpression ||
        stripParens(comparison.Right).Kind == shimast.KindTypeOfExpression
    }
  }
  return false
}

func init() {
  Register(unicornPreferTypeError{})
}
