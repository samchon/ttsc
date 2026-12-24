// unicorn/prefer-response-static-json: `new Response(JSON.stringify(value), …)`
// is the manual two-step recipe — stringify then construct — that the
// platform's `Response.json(value, …)` static factory now performs in
// one call. The static factory also sets `Content-Type: application/json`
// automatically; the manual form leaves the header to the author.
//
// AST-only: visit each `NewExpression`. Match when the callee identifier
// is the global `Response` AND the first argument is `JSON.stringify(value)`
// with no replacer or indentation, which `Response.json` cannot take. Other
// arguments of the constructor (init
// options) are intentionally not inspected — the rule fires regardless
// of headers/status because the simpler factory handles both shapes.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-response-static-json.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornPreferResponseStaticJson struct{}

func (unicornPreferResponseStaticJson) Name() string {
  return "unicorn/prefer-response-static-json"
}
func (unicornPreferResponseStaticJson) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindNewExpression}
}
func (unicornPreferResponseStaticJson) Check(ctx *Context, node *shimast.Node) {
  callee := stripParens(node.Expression())
  if identifierText(callee) != "Response" || !namesGlobal(ctx, callee) {
    return
  }
  arguments := node.Arguments()
  if len(arguments) == 0 || plainJSONArgument(ctx, arguments[0], "stringify") == nil {
    return
  }
  ctx.Report(node, "Prefer `Response.json(value)` over `new Response(JSON.stringify(value), ...)`.")
}

func init() {
  Register(unicornPreferResponseStaticJson{})
}
