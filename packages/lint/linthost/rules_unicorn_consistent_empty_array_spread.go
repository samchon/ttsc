// unicorn/consistent-empty-array-spread: when an array literal contains
// a spread of a ternary, both branches should be arrays so the runtime
// shape of the parent literal stays uniform. The lopsided form
// `[1, ...(cond ? [x] : 2)]` mixes "spread an array" and "spread a
// non-array" — only one branch yields the structural shape the reader
// expects.
//
// AST-only: visit each `ArrayLiteralExpression`. For every element
// that is a `SpreadElement` wrapping a `ConditionalExpression`, fire
// when one of the two branches is an array literal and the other one is
// visibly no array, such as a string, a number or an object literal. A name
// or a call may well be an array, so `cond ? [x] : xs` passes. Upstream reports
// only an empty string beside an array and `[]` beside a string. The diagnostic
// anchors on the spread so the editor highlights both the `...` and the ternary.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/consistent-empty-array-spread.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornConsistentEmptyArraySpread struct{}

func (unicornConsistentEmptyArraySpread) Name() string {
  return "unicorn/consistent-empty-array-spread"
}
func (unicornConsistentEmptyArraySpread) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindArrayLiteralExpression}
}
func (unicornConsistentEmptyArraySpread) Check(ctx *Context, node *shimast.Node) {
  for _, element := range node.Elements() {
    if element.Kind != shimast.KindSpreadElement {
      continue
    }
    inner := unwrapReferenceExpression(element.Expression())
    if inner.Kind != shimast.KindConditionalExpression {
      continue
    }
    conditional := inner.AsConditionalExpression()
    whenTrue := unwrapReferenceExpression(conditional.WhenTrue)
    whenFalse := unwrapReferenceExpression(conditional.WhenFalse)
    if whenTrue.Kind == shimast.KindArrayLiteralExpression && unicornIsVisiblyNoArray(whenFalse) ||
      whenFalse.Kind == shimast.KindArrayLiteralExpression && unicornIsVisiblyNoArray(whenTrue) {
      ctx.Report(element, "When spreading a ternary in an array literal, both branches should be arrays.")
    }
  }
}

// unicornIsVisiblyNoArray reports whether the syntax of an expression alone
// tells that its value is no array.
func unicornIsVisiblyNoArray(node *shimast.Node) bool {
  switch node.Kind {
  case shimast.KindObjectLiteralExpression, shimast.KindRegularExpressionLiteral,
    shimast.KindArrowFunction, shimast.KindFunctionExpression, shimast.KindClassExpression:
    return true
  }
  return yieldsPrimitive(node) || readsUndefined(node)
}

func init() {
  Register(unicornConsistentEmptyArraySpread{})
}
