// unicorn/prefer-array-some: `arr.filter(predicate).length > 0` walks the
// whole array and allocates an intermediate filtered array just to ask
// the boolean question "does any element match?". `arr.some(predicate)`
// short-circuits at the first hit and reads as the intent.
//
// AST-only: visit each `BinaryExpression`. The operator must be one of
// `>`, `!==`, `!=`. The left operand must be
// `PropertyAccess(CallExpression(_, filter), length)`. The right operand
// must be the numeric literal `0`. Reports on the binary expression.
//
// The receiver has no type here, so `unicornFiltersByCallback` tells an array's
// `filter` by its spelling.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-array-some.md
package linthost

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type unicornPreferArraySome struct{}

func (unicornPreferArraySome) Name() string { return "unicorn/prefer-array-some" }
func (unicornPreferArraySome) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindBinaryExpression}
}
func (unicornPreferArraySome) Check(ctx *Context, node *shimast.Node) {
  bin := node.AsBinaryExpression()
  if bin == nil || bin.OperatorToken == nil || bin.Left == nil || bin.Right == nil {
    return
  }
  switch bin.OperatorToken.Kind {
  case shimast.KindGreaterThanToken,
    shimast.KindExclamationEqualsEqualsToken,
    shimast.KindExclamationEqualsToken:
  default:
    return
  }
  right := stripParens(bin.Right)
  if right == nil || right.Kind != shimast.KindNumericLiteral {
    return
  }
  if numericLiteralText(right) != "0" {
    return
  }
  left := stripParens(bin.Left)
  if left == nil || left.Kind != shimast.KindPropertyAccessExpression {
    return
  }
  outer := left.AsPropertyAccessExpression()
  if outer == nil || identifierText(outer.Name()) != "length" {
    return
  }
  if !unicornFiltersByCallback(stripParens(outer.Expression)) {
    return
  }
  ctx.Report(node, "Prefer `Array#some()` over `.filter(...).length > 0`.")
}

// unicornFiltersByCallback reports whether node is a call `xs.filter(callback)`
// that may be an array's. The first argument has to be possible as a callback, so
// `query.filter({ id })` is none, nor is `filter?.(…)`, which may not run. The
// receiver is no library that takes the collection as an argument, and no jQuery
// object by its name.
func unicornFiltersByCallback(node *shimast.Node) bool {
  if node.Kind != shimast.KindCallExpression || hasQuestionDot(node) {
    return false
  }
  callee, arguments := stripParens(node.Expression()), node.Arguments()
  if callee.Kind != shimast.KindPropertyAccessExpression || identifierText(callee.Name()) != "filter" ||
    len(arguments) == 0 || unicornIsNoFunction(arguments[0]) {
    return false
  }
  receiver := stripParens(callee.Expression())
  return !strings.HasPrefix(identifierText(receiver), "$") && !unicornIsArrayMethodLookalike(receiver)
}

func init() {
  Register(unicornPreferArraySome{})
}
