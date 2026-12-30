// unicorn/prefer-math-trunc: `~~x` and `x | 0` are folk idioms for
// integer truncation that ride on the implicit Int32 coercion of the
// bitwise operators. They lose values outside the int32 range and
// confuse readers expecting a real math function. `Math.trunc(x)`
// expresses the intent directly and handles the full numeric range.
//
// AST-only: visit `KindBinaryExpression` and `KindPrefixUnaryExpression`.
// Fire on:
//
//   - `x | 0`, `x ^ 0`, `x >> 0`, `x << 0` and their assignments such as
//     `x |= 0` — a BinaryExpression whose right operand is the numeric
//     literal `0`. `x >>> 0` makes an unsigned integer and is no truncation.
//   - `~~x` — a PrefixUnaryExpression with `~` whose operand is itself
//     a PrefixUnaryExpression with `~` (the parser nests them as
//     `~(~x)`). A longer run such as `~~~x` holds one truncation, the
//     innermost pair.
//
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-math-trunc.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornPreferMathTrunc struct{}

func (unicornPreferMathTrunc) Name() string { return "unicorn/prefer-math-trunc" }
func (unicornPreferMathTrunc) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindBinaryExpression, shimast.KindPrefixUnaryExpression}
}
func (unicornPreferMathTrunc) Check(ctx *Context, node *shimast.Node) {
  switch node.Kind {
  case shimast.KindBinaryExpression:
    expr := node.AsBinaryExpression()
    switch expr.OperatorToken.Kind {
    case shimast.KindBarToken, shimast.KindBarEqualsToken,
      shimast.KindCaretToken, shimast.KindCaretEqualsToken,
      shimast.KindGreaterThanGreaterThanToken, shimast.KindGreaterThanGreaterThanEqualsToken,
      shimast.KindLessThanLessThanToken, shimast.KindLessThanLessThanEqualsToken:
    default:
      return
    }
    right := stripParens(expr.Right)
    if right.Kind != shimast.KindNumericLiteral || numericLiteralText(right) != "0" {
      return
    }
  case shimast.KindPrefixUnaryExpression:
    outer := node.AsPrefixUnaryExpression()
    if outer.Operator != shimast.KindTildeToken {
      return
    }
    operand := stripParens(outer.Operand)
    if !isBitwiseNot(operand) || isBitwiseNot(stripParens(operand.AsPrefixUnaryExpression().Operand)) {
      return
    }
  }
  ctx.Report(node, "Prefer `Math.trunc(x)` over a bitwise operation such as `~~x` or `x | 0` for integer truncation.")
}

func isBitwiseNot(node *shimast.Node) bool {
  return node.Kind == shimast.KindPrefixUnaryExpression && node.AsPrefixUnaryExpression().Operator == shimast.KindTildeToken
}

func init() {
  Register(unicornPreferMathTrunc{})
}
