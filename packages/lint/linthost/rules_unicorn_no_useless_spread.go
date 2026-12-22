// unicorn/no-useless-spread: a spread that builds a collection only to take it
// apart again allocates it for no observable effect. The rule reports
//
//   - an array literal spread into an array or into arguments, `[a, ...[b, c]]`,
//     and an object literal spread into an object, `{ a, ...{ b } }`;
//   - an iterable spread into an array for a call that takes any iterable,
//     `new Set([...a])` or `Promise.all([...a])`, for `for…of` and for `yield*`;
//   - a copy of an array that a call has just created, `[...a.toSorted()]`.
//
// Calls such as `map` and `slice` are left alone, whose result is an iterator
// or a string for another receiver. The rule offers no edit: a loop that changes
// the collection it walks needs its copy.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/no-useless-spread.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornNoUselessSpread struct{}

func (unicornNoUselessSpread) Name() string { return "unicorn/no-useless-spread" }
func (unicornNoUselessSpread) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSpreadElement, shimast.KindSpreadAssignment}
}
func (unicornNoUselessSpread) Check(ctx *Context, node *shimast.Node) {
  spread := stripParens(node.Expression())
  if node.Kind == shimast.KindSpreadAssignment {
    if spread.Kind == shimast.KindObjectLiteralExpression {
      ctx.Report(node, "Don't spread an object literal into an object literal; write its properties there.")
    }
    return
  }
  if spread.Kind == shimast.KindArrayLiteralExpression {
    ctx.Report(node, "Don't spread an array literal; write its elements there.")
    return
  }
  array := node.Parent
  if array.Kind != shimast.KindArrayLiteralExpression || len(array.Elements()) != 1 {
    return
  }
  if unicornCreatesArray(ctx, spread) {
    ctx.Report(array, "Don't copy an array that was just created.")
    return
  }
  value := array
  for value.Parent.Kind == shimast.KindParenthesizedExpression {
    value = value.Parent
  }
  if unicornTakesIterable(ctx, value) || unicornIsLooped(value) {
    ctx.Report(array, "Don't spread an iterable into an array where the iterable itself works.")
  }
}

// unicornCreatesArray reports whether node is a call that returns a new array
// for every receiver that has the method.
func unicornCreatesArray(ctx *Context, node *shimast.Node) bool {
  if node.Kind != shimast.KindCallExpression {
    return false
  }
  callee := node.Expression()
  _, method, ok := propertyAccessParts(callee)
  if !ok {
    return false
  }
  switch method {
  case "flat", "split", "splice", "toReversed", "toSorted", "toSpliced":
    return true
  case "entries", "keys", "values":
    return readsGlobalMember(ctx, callee, "Object", method)
  case "from", "of":
    return readsGlobalMember(ctx, callee, "Array", method)
  }
  return false
}

func init() {
  Register(unicornNoUselessSpread{})
}
