package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

// noThrowLiteral: throw should always pass an Error subclass.
// https://eslint.org/docs/latest/rules/no-throw-literal
type noThrowLiteral struct{}

func (noThrowLiteral) Name() string           { return "no-throw-literal" }
func (noThrowLiteral) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindThrowStatement} }
func (noThrowLiteral) Check(ctx *Context, node *shimast.Node) {
  throw := node.AsThrowStatement()
  if throw == nil {
    return
  }
  if throw.Expression != nil && !couldBeError(throw.Expression) {
    ctx.Report(throw.Expression, "Expected an error object to be thrown.")
  }
}

// couldBeError reports whether the value of node may be an error object, as far
// as its syntax tells. It names the expressions whose value never is one, and
// leaves every other expression alone.
func couldBeError(node *shimast.Node) bool {
  node = unwrapReferenceExpression(node)
  if node == nil {
    return true
  }
  switch node.Kind {
  case shimast.KindIdentifier:
    return !readsUndefined(node)
  case shimast.KindCallExpression:
    // `import()` always gives a Promise.
    return node.Expression().Kind != shimast.KindImportKeyword
  case shimast.KindTemplateExpression,
    shimast.KindObjectLiteralExpression,
    shimast.KindArrayLiteralExpression,
    shimast.KindFunctionExpression,
    shimast.KindArrowFunction,
    shimast.KindClassExpression,
    shimast.KindPrefixUnaryExpression,
    shimast.KindPostfixUnaryExpression,
    shimast.KindTypeOfExpression,
    shimast.KindVoidExpression,
    shimast.KindDeleteExpression:
    return false
  case shimast.KindConditionalExpression:
    conditional := node.AsConditionalExpression()
    return couldBeError(conditional.WhenTrue) || couldBeError(conditional.WhenFalse)
  case shimast.KindBinaryExpression:
    expr := node.AsBinaryExpression()
    switch expr.OperatorToken.Kind {
    // A thrown `a && b` is `b`, unless `a` is falsy and so no error.
    case shimast.KindCommaToken,
      shimast.KindEqualsToken,
      shimast.KindAmpersandAmpersandToken,
      shimast.KindAmpersandAmpersandEqualsToken:
      return couldBeError(expr.Right)
    case shimast.KindBarBarToken,
      shimast.KindBarBarEqualsToken,
      shimast.KindQuestionQuestionToken,
      shimast.KindQuestionQuestionEqualsToken:
      return couldBeError(expr.Left) || couldBeError(expr.Right)
    }
    return false
  }
  return !isLiteralExpression(node)
}

func init() {
  Register(noThrowLiteral{})
}
