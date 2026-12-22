// unicorn/no-single-promise-in-promise-methods:
// `Promise.all([single])`, `Promise.race([single])`, and
// `Promise.any([single])` are redundant wrappers — the result is just
// `single` (or a one-element array wrapping its resolution, which the
// caller can produce trivially). The wrapper hides the fact that there is
// only one promise in flight and forces an extra allocation for no
// behavioral difference. `Promise.allSettled([single])` differs: it never
// rejects and answers with a status record.
//
// The call must have exactly one argument, an array literal with exactly one
// element, and `Promise` has to be the global.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/no-single-promise-in-promise-methods.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornNoSinglePromiseInPromiseMethods struct{}

func (unicornNoSinglePromiseInPromiseMethods) Name() string {
  return "unicorn/no-single-promise-in-promise-methods"
}
func (unicornNoSinglePromiseInPromiseMethods) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (unicornNoSinglePromiseInPromiseMethods) Check(ctx *Context, node *shimast.Node) {
  switch unicornPromiseCombinator(ctx, node) {
  case "", "allSettled":
    return
  }
  arguments := node.Arguments()
  if len(arguments) != 1 {
    return
  }
  members := stripParens(arguments[0])
  if members.Kind != shimast.KindArrayLiteralExpression || len(members.Elements()) != 1 {
    return
  }
  // `[...promises]` can hold any number, and `[,]` holds none.
  switch members.Elements()[0].Kind {
  case shimast.KindSpreadElement, shimast.KindOmittedExpression:
    return
  }
  ctx.Report(node, "Don't wrap a single promise in `Promise.<method>([...])` — the wrapper is redundant.")
}

func init() {
  Register(unicornNoSinglePromiseInPromiseMethods{})
}
