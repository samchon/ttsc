// unicorn/no-await-in-promise-methods: awaiting an element inside the
// array argument of `Promise.all` / `Promise.allSettled` / `Promise.race`
// / `Promise.any` defeats the parallelism the call exists for. The
// awaits resolve serially in source order before the array is even
// handed to `Promise.<method>`, so the combinator only sees the
// already-resolved values.
//
// `Promise` has to be the global. The report stands on the `await`, also when
// it is in parentheses.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/no-await-in-promise-methods.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornNoAwaitInPromiseMethods struct{}

func (unicornNoAwaitInPromiseMethods) Name() string {
  return "unicorn/no-await-in-promise-methods"
}
func (unicornNoAwaitInPromiseMethods) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (unicornNoAwaitInPromiseMethods) Check(ctx *Context, node *shimast.Node) {
  method := unicornPromiseCombinator(ctx, node)
  arguments := node.Arguments()
  if method == "" || len(arguments) != 1 {
    return
  }
  members := stripParens(arguments[0])
  if members.Kind != shimast.KindArrayLiteralExpression {
    return
  }
  for _, member := range members.Elements() {
    if member = stripParens(member); member.Kind == shimast.KindAwaitExpression {
      ctx.Report(member, "Don't `await` inside `Promise."+method+"` array members — the awaits serialize the calls.")
    }
  }
}

// unicornPromiseCombinator returns the method of the global Promise that a call
// passes many promises to, or "".
func unicornPromiseCombinator(ctx *Context, call *shimast.Node) string {
  object, method, ok := promiseAggregatorCallParts(call.AsCallExpression())
  if !ok || readsGlobal(ctx, object, "Promise") == "" {
    return ""
  }
  return method
}

func init() {
  Register(unicornNoAwaitInPromiseMethods{})
}
