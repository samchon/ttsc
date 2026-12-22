// unicorn/prefer-spread suggests reviewing single-argument Array.from calls
// for a spread copy. Array.from also accepts non-iterable array-like values,
// which spread rejects. An object literal such as `{ length: 3 }` is one, so it
// is not reported. For any other argument, whose type the rule does not read,
// authors must establish iterable input before making the change. No edit is
// supplied. Calls with a mapper or thisArg are not reported.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-spread.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornPreferSpread struct{}

func (unicornPreferSpread) Name() string { return "unicorn/prefer-spread" }
func (unicornPreferSpread) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (unicornPreferSpread) Check(ctx *Context, node *shimast.Node) {
  arguments := node.Arguments()
  if len(arguments) != 1 || arguments[0].Kind == shimast.KindSpreadElement ||
    stripParens(arguments[0]).Kind == shimast.KindObjectLiteralExpression ||
    !readsGlobalMember(ctx, node.Expression(), "Array", "from") {
    return
  }
  ctx.Report(node, "Consider spread `[...x]` when the argument is iterable and no mapping is needed.")
}

func init() {
  Register(unicornPreferSpread{})
}
