// unicorn/no-useless-promise-resolve-reject: inside an `async`
// function, `return x` already wraps the value in a resolved promise
// and `throw err` already produces a rejected one. Writing `return
// Promise.resolve(x)` or `return Promise.reject(err)` rebuilds the
// wrapper the runtime would build anyway, hides the actual value
// behind an extra call, and reads as if the author forgot the
// function was async.
//
// The rule reads the value that an async function returns, by `return` or as
// the expression body of an arrow, and the value that an async generator
// yields, since such a `yield` awaits it. `yield*` takes an iterable and is left
// alone. `Promise` has to be the global.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/no-useless-promise-resolve-reject.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornNoUselessPromiseResolveReject struct{}

func (unicornNoUselessPromiseResolveReject) Name() string {
  return "unicorn/no-useless-promise-resolve-reject"
}
func (unicornNoUselessPromiseResolveReject) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindReturnStatement, shimast.KindYieldExpression, shimast.KindArrowFunction}
}
func (unicornNoUselessPromiseResolveReject) Check(ctx *Context, node *shimast.Node) {
  var reported, value, function *shimast.Node
  switch node.Kind {
  case shimast.KindReturnStatement:
    reported, value, function = node, node.Expression(), nearestFunction(node)
  case shimast.KindYieldExpression:
    if yield := node.AsYieldExpression(); yield.AsteriskToken == nil {
      reported, value, function = node, yield.Expression, nearestFunction(node)
    }
  case shimast.KindArrowFunction:
    reported, value, function = node.Body(), node.Body(), node
  }
  value = stripParens(value)
  if value == nil || value.Kind != shimast.KindCallExpression || !hasModifier(function, shimast.KindAsyncKeyword) {
    return
  }
  callee := value.Expression()
  if readsGlobalMember(ctx, callee, "Promise", "resolve") || readsGlobalMember(ctx, callee, "Promise", "reject") {
    ctx.Report(reported, "In `async` functions, `return x` and `throw e` work identically — drop the `Promise.<method>` wrapper.")
  }
}

func init() {
  Register(unicornNoUselessPromiseResolveReject{})
}
