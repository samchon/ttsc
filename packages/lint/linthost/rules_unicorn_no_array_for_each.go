// unicorn/no-array-for-each: `Array#forEach` is harder to short-circuit and
// to reason about than a `for…of` loop — `break`/`continue`/`return` from
// the loop body all become per-iteration callback returns with different
// semantics, and async/await inside the callback silently no-ops because
// the iteration callback is not awaited.
//
// The receiver is not type-checked: the syntactic shape is the signal the rule
// wants to discourage. Libraries whose `forEach` takes the collection as an
// argument, such as `React.Children.forEach(children, …)`, are no array.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-array-for-each.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornNoArrayForEach struct{}

func (unicornNoArrayForEach) Name() string { return "unicorn/no-array-for-each" }
func (unicornNoArrayForEach) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (unicornNoArrayForEach) Check(ctx *Context, node *shimast.Node) {
  if iteratesItsReceiver(node) {
    ctx.Report(node, "Use `for…of` instead of `.forEach(…)`.")
  }
}

func init() {
  Register(unicornNoArrayForEach{})
}
