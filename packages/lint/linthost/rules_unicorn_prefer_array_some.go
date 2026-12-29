// unicorn/prefer-array-some: a search whose result only answers "does any
// element match?" does too much. `arr.filter(predicate).length > 0` walks the
// whole array and builds an intermediate list, and `find` and `findIndex` return
// something nobody reads. `arr.some(predicate)` short-circuits at the first hit
// and reads as the intent.
//
// AST-only. The rule reports
//
//   - `.filter(f).length` compared by `>`, `!==` or `!=` with `0`;
//   - `.findIndex(f)` and `.findLastIndex(f)` compared with `-1` by `===`, `!==`,
//     `==`, `!=` or `>`, or with `0` by `>=` or `<`;
//   - `.find(f)` and `.findLast(f)` compared with `undefined`, or by `==` or `!=`
//     with `null`;
//   - `.find(f)` and `.findLast(f)` whose value is only tested, as by `if`, `!`
//     or `Boolean()`, also through `&&` and `||`.
//
// The receiver has no type here, so `unicornCallsWithCallback` tells an array's
// method by its spelling.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-array-some.md
package linthost

import (
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type unicornPreferArraySome struct{}

func (unicornPreferArraySome) Name() string { return "unicorn/prefer-array-some" }
func (unicornPreferArraySome) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindBinaryExpression, shimast.KindCallExpression}
}
func (unicornPreferArraySome) Check(ctx *Context, node *shimast.Node) {
  if node.Kind == shimast.KindCallExpression {
    if !unicornFindsAnElement(node) {
      return
    }
    if chain := unicornLogicalChainAround(node); isInBooleanContext(chain) || isBooleanCallArgument(ctx, chain) {
      ctx.Report(node, "Prefer `Array#some()` over a tested `.find(...)`.")
    }
    return
  }
  comparison := node.AsBinaryExpression()
  left, operator := stripParens(comparison.Left), comparison.OperatorToken.Kind
  switch {
  case left.Kind == shimast.KindPropertyAccessExpression:
    switch operator {
    case shimast.KindGreaterThanToken,
      shimast.KindExclamationEqualsEqualsToken,
      shimast.KindExclamationEqualsToken:
    default:
      return
    }
    if identifierText(left.Name()) == "length" && unicornPreferIncludesIsZero(comparison.Right) &&
      unicornCallsWithCallback(stripParens(left.Expression()), "filter") {
      ctx.Report(node, "Prefer `Array#some()` over `.filter(...).length > 0`.")
    }
  case unicornFindsAnElement(left):
    if unicornComparesWithNothing(operator, comparison.Right) {
      ctx.Report(node, "Prefer `Array#some()` over a tested `.find(...)`.")
    }
  case unicornCallsWithCallback(left, "findIndex", "findLastIndex"):
    if len(left.Arguments()) == 1 && !hasQuestionDot(stripParens(left.Expression())) &&
      unicornAsksWhetherFound(operator, comparison.Right) {
      ctx.Report(node, "Prefer `Array#some()` over a tested `.findIndex(...)`.")
    }
  }
}

// unicornFindsAnElement reports whether node is `xs.find(callback)` or
// `xs.findLast(callback)`, with or without a `this` value. `xs?.find(f)` may be
// `undefined` for another reason.
func unicornFindsAnElement(node *shimast.Node) bool {
  return unicornCallsWithCallback(node, "find", "findLast") && len(node.Arguments()) <= 2 &&
    !hasQuestionDot(stripParens(node.Expression()))
}

// unicornComparesWithNothing reports whether a comparison asks if its left side
// is `undefined`, which a loose one also asks with `null`.
func unicornComparesWithNothing(operator shimast.Kind, right *shimast.Node) bool {
  switch operator {
  case shimast.KindEqualsEqualsToken, shimast.KindExclamationEqualsToken:
    return readsUndefined(right) || stripParens(right).Kind == shimast.KindNullKeyword
  case shimast.KindEqualsEqualsEqualsToken, shimast.KindExclamationEqualsEqualsToken:
    return readsUndefined(right)
  }
  return false
}

// unicornCallsWithCallback reports whether node is a call `xs.<method>(callback)`
// of one of methods that may be an array's. The first argument has to be
// possible as a callback, so `query.filter({ id })` is none, nor is
// `filter?.(…)`, which may not run. The receiver is no library that takes the
// collection as an argument, and no jQuery object by its name.
func unicornCallsWithCallback(node *shimast.Node, methods ...string) bool {
  if node.Kind != shimast.KindCallExpression || hasQuestionDot(node) {
    return false
  }
  callee, arguments := stripParens(node.Expression()), node.Arguments()
  if callee.Kind != shimast.KindPropertyAccessExpression || !slices.Contains(methods, identifierText(callee.Name())) ||
    len(arguments) == 0 || unicornIsNoFunction(arguments[0]) {
    return false
  }
  receiver := stripParens(callee.Expression())
  return !strings.HasPrefix(identifierText(receiver), "$") && !unicornIsArrayMethodLookalike(receiver)
}

func init() {
  Register(unicornPreferArraySome{})
}
