// unicorn/prefer-modern-math-apis: `Math.log(x) * Math.LOG10E` is the
// classical pre-ES2015 spelling of `Math.log10(x)`. The arithmetic
// identity is exact in the abstract but loses precision once it goes
// through IEEE-754 arithmetic, and the modern call also reads as
// the operation it actually performs.
//
// AST-only. Fire on:
//
//   - `Math.log(x)` multiplied by `Math.LOG10E` or `Math.LOG2E`, in either
//     order, or divided by `Math.LN10` or `Math.LN2`.
//   - `Math.sqrt` of a sum of squares, which is `Math.hypot`, and of one
//     square, which is `Math.abs`. A square is `x ** 2` or `x * x`.
//
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-modern-math-apis.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornPreferModernMathApis struct{}

func (unicornPreferModernMathApis) Name() string { return "unicorn/prefer-modern-math-apis" }
func (unicornPreferModernMathApis) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindBinaryExpression, shimast.KindCallExpression}
}
func (unicornPreferModernMathApis) Check(ctx *Context, node *shimast.Node) {
  if node.Kind == shimast.KindCallExpression {
    if argument := unicornMathArgument(ctx, node, "sqrt"); argument != nil {
      switch unicornCountSquares(argument) {
      case 0:
      case 1:
        ctx.Report(node, "Prefer `Math.abs(x)` over `Math.sqrt(x ** 2)`.")
      default:
        ctx.Report(node, "Prefer `Math.hypot(…)` over `Math.sqrt` of a sum of squares.")
      }
    }
    return
  }
  binary := node.AsBinaryExpression()
  switch binary.OperatorToken.Kind {
  case shimast.KindAsteriskToken:
    if modern := unicornModernLogarithm(ctx, binary.Left, binary.Right, "LOG10E", "LOG2E"); modern != "" {
      ctx.Report(node, "Prefer `"+modern+"(x)` over a scaled `Math.log(x)`.")
    } else if modern := unicornModernLogarithm(ctx, binary.Right, binary.Left, "LOG10E", "LOG2E"); modern != "" {
      ctx.Report(node, "Prefer `"+modern+"(x)` over a scaled `Math.log(x)`.")
    }
  case shimast.KindSlashToken:
    if modern := unicornModernLogarithm(ctx, binary.Left, binary.Right, "LN10", "LN2"); modern != "" {
      ctx.Report(node, "Prefer `"+modern+"(x)` over a scaled `Math.log(x)`.")
    }
  }
}

// unicornMathArgument returns the only argument of a call of the global
// `Math[method]`, or nil.
func unicornMathArgument(ctx *Context, node *shimast.Node, method string) *shimast.Node {
  node = stripParens(node)
  if node.Kind != shimast.KindCallExpression || !readsGlobalMember(ctx, node.Expression(), "Math", method) {
    return nil
  }
  arguments := node.Arguments()
  if len(arguments) != 1 || arguments[0].Kind == shimast.KindSpreadElement {
    return nil
  }
  return arguments[0]
}

// unicornModernLogarithm returns the function that computes `Math.log(x)`
// scaled by the constant of base ten or two, or "".
func unicornModernLogarithm(ctx *Context, logarithm, scale *shimast.Node, ten, two string) string {
  if unicornMathArgument(ctx, logarithm, "log") == nil {
    return ""
  }
  if readsGlobalMember(ctx, scale, "Math", ten) {
    return "Math.log10"
  }
  if readsGlobalMember(ctx, scale, "Math", two) {
    return "Math.log2"
  }
  return ""
}

// unicornCountSquares returns the number of squares whose sum expression is, or
// zero when it has another term.
func unicornCountSquares(expression *shimast.Node) int {
  expression = stripParens(expression)
  if expression.Kind != shimast.KindBinaryExpression {
    return 0
  }
  binary := expression.AsBinaryExpression()
  switch binary.OperatorToken.Kind {
  case shimast.KindPlusToken:
    left, right := unicornCountSquares(binary.Left), unicornCountSquares(binary.Right)
    if left == 0 || right == 0 {
      return 0
    }
    return left + right
  case shimast.KindAsteriskToken:
    if sameReferenceExpression(binary.Left, binary.Right) {
      return 1
    }
  case shimast.KindAsteriskAsteriskToken:
    if power := stripParens(binary.Right); power.Kind == shimast.KindNumericLiteral && numericLiteralText(power) == "2" {
      return 1
    }
  }
  return 0
}

func init() {
  Register(unicornPreferModernMathApis{})
}
