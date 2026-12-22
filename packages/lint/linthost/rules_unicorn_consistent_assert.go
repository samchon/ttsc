// unicorn/consistent-assert: `assert.equal` and `assert.notEqual` perform
// loose equality (`==` / `!=`) at the runtime layer. The Node `assert`
// module ships strict counterparts — `assert.strictEqual` and
// `assert.notStrictEqual` — that read identically at the call site but
// hold the stronger invariant. The rule pins the strict variants so
// equality assertions don't silently accept type coercions.
//
// Visit each `CallExpression` and match a callee whose object is the module
// `node:assert` and whose method is one of the loose-equality pair. The
// `equal` of its `strict` export, and of an `assert` from another library, is
// left alone. The diagnostic anchors on the call.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/consistent-assert.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornConsistentAssert struct{}

func (unicornConsistentAssert) Name() string { return "unicorn/consistent-assert" }
func (unicornConsistentAssert) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (unicornConsistentAssert) Check(ctx *Context, node *shimast.Node) {
  call := node.AsCallExpression()
  if call == nil || call.Expression == nil ||
    call.Expression.Kind != shimast.KindPropertyAccessExpression {
    return
  }
  access := call.Expression.AsPropertyAccessExpression()
  if access == nil || access.Expression == nil {
    return
  }
  switch identifierText(access.Name()) {
  case "equal", "notEqual":
    if readsNodeGlobal(ctx, access.Expression, "assert", "assert") {
      ctx.Report(node, "Use the strict variant — `assert.strictEqual` / `assert.notStrictEqual`.")
    }
  }
}

func init() {
  Register(unicornConsistentAssert{})
}
