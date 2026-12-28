// unicorn/prefer-math-min-max: `a < b ? a : b` is the long-hand spelling
// of `Math.min(a, b)`; the conditional adds a branch and reads each
// operand twice to do what the built-in does in one call. The built-ins
// also handle the NaN edge case the conditional silently mis-routes,
// so the rule pushes authors to switch.
//
// AST-only: visit `KindConditionalExpression`. Fire when the condition
// (after `stripParens`) is a `KindBinaryExpression` whose operator is one
// of `<`, `<=`, `>`, `>=` AND its two operands read textually as the
// two branches of the conditional (either order — `a < b ? a : b` and
// `a < b ? b : a` both qualify, since the rule covers both `Math.min`
// and `Math.max`). Type assertions around an operand do not count for that.
//
// The built-ins take numbers only: they throw for a BigInt and give a number for
// a `Date` or a text. So an operand that the source shows to be something else is
// left alone: a literal, `BigInt(…)`, `new Date()`, an assertion or annotation of
// another type than `number`, or a variable that starts with such a value.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-math-min-max.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornPreferMathMinMax struct{}

func (unicornPreferMathMinMax) Name() string { return "unicorn/prefer-math-min-max" }
func (unicornPreferMathMinMax) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindConditionalExpression}
}
func (unicornPreferMathMinMax) Check(ctx *Context, node *shimast.Node) {
  cond := node.AsConditionalExpression()
  if cond == nil {
    return
  }
  condExpr := stripParens(cond.Condition)
  if condExpr == nil || condExpr.Kind != shimast.KindBinaryExpression {
    return
  }
  bin := condExpr.AsBinaryExpression()
  if bin == nil || bin.OperatorToken == nil {
    return
  }
  switch bin.OperatorToken.Kind {
  case shimast.KindLessThanToken,
    shimast.KindLessThanEqualsToken,
    shimast.KindGreaterThanToken,
    shimast.KindGreaterThanEqualsToken:
  default:
    return
  }
  leftText := nodeText(ctx.File, unwrapReferenceExpression(bin.Left))
  rightText := nodeText(ctx.File, unwrapReferenceExpression(bin.Right))
  if leftText == "" || rightText == "" {
    return
  }
  trueText := nodeText(ctx.File, unwrapReferenceExpression(cond.WhenTrue))
  falseText := nodeText(ctx.File, unwrapReferenceExpression(cond.WhenFalse))
  if (leftText != trueText || rightText != falseText) && (leftText != falseText || rightText != trueText) {
    return
  }
  if unicornIsNoNumber(ctx, bin.Left) || unicornIsNoNumber(ctx, bin.Right) {
    return
  }
  ctx.Report(node, "Prefer `Math.min` / `Math.max` over a conditional comparing the same two values.")
}

// unicornIsNoNumber reports whether the source shows that an operand is no
// number, by its own form or by the declaration of the variable it reads. As
// upstream does, it looks through `!` and takes the type of an assertion, and
// does not look through `satisfies`.
func unicornIsNoNumber(ctx *Context, operand *shimast.Node) bool {
  operand = stripParens(operand)
  for operand.Kind == shimast.KindNonNullExpression {
    operand = stripParens(operand.Expression())
  }
  switch operand.Kind {
  case shimast.KindAsExpression, shimast.KindTypeAssertionExpression:
    return !unicornIsNumberType(ctx, operand.Type())
  case shimast.KindIdentifier:
    binding := lexicalScopesOf(ctx, operand).bindingOf(operand)
    if binding == nil || binding.declaration.Name() != binding.name {
      return false
    }
    switch binding.declaration.Kind {
    case shimast.KindVariableDeclaration, shimast.KindParameter:
      if annotation := binding.declaration.Type(); annotation != nil {
        return !unicornIsNumberType(ctx, annotation)
      }
      initializer := binding.declaration.Initializer()
      return initializer != nil && unicornMakesNoNumber(ctx, initializer)
    }
    return false
  }
  return unicornMakesNoNumber(ctx, operand)
}

// unicornMakesNoNumber reports whether the form of an expression alone tells
// that its value is no number.
func unicornMakesNoNumber(ctx *Context, expression *shimast.Node) bool {
  expression = stripParens(expression)
  switch expression.Kind {
  case shimast.KindBigIntLiteral, shimast.KindStringLiteral, shimast.KindNoSubstitutionTemplateLiteral,
    shimast.KindTemplateExpression, shimast.KindTrueKeyword, shimast.KindFalseKeyword, shimast.KindNullKeyword,
    shimast.KindRegularExpressionLiteral:
    return true
  case shimast.KindCallExpression:
    return readsGlobal(ctx, expression.Expression(), "BigInt") != ""
  case shimast.KindNewExpression:
    return readsGlobal(ctx, expression.Expression(), "Date") != ""
  }
  return false
}

// unicornIsNumberType reports whether a type node is `number` or `Number`.
func unicornIsNumberType(ctx *Context, node *shimast.Node) bool {
  return node.Kind == shimast.KindNumberKeyword || readsGlobalType(ctx, node, "Number") != ""
}

func init() {
  Register(unicornPreferMathMinMax{})
}
