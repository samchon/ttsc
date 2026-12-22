// unicorn/prefer-modern-dom-apis: `Node#insertBefore`, `Node#replaceChild`,
// `Element#insertAdjacentText` and `Element#insertAdjacentElement` are the
// legacy mutation methods that still require the caller to thread a parent
// node or a position and pass arguments in a specific order. The `before` /
// `after` / `replaceWith` family on `ChildNode` is the supported modern shape
// and accepts a variadic list of nodes and strings without needing the parent
// reference.
//
// AST-only: visit each `CallExpression`, match a property-access callee
// whose method identifier is one of the legacy mutation names, and fire
// on a call with the two arguments each of them takes. The receiver is not
// validated. `insertBefore(node, null)` appends the node, which `before` has
// no form for.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-modern-dom-apis.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

var unicornPreferModernDomApisMethods = map[string]string{
  "insertBefore":          "`before`",
  "replaceChild":          "`replaceWith`",
  "insertAdjacentText":    "`before` / `after` / `prepend` / `append`",
  "insertAdjacentElement": "`before` / `after` / `prepend` / `append`",
}

type unicornPreferModernDomApis struct{}

func (unicornPreferModernDomApis) Name() string { return "unicorn/prefer-modern-dom-apis" }
func (unicornPreferModernDomApis) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (unicornPreferModernDomApis) Check(ctx *Context, node *shimast.Node) {
  callee := node.Expression()
  if callee.Kind != shimast.KindPropertyAccessExpression {
    return
  }
  method := identifierText(callee.Name())
  modern, ok := unicornPreferModernDomApisMethods[method]
  arguments := node.Arguments()
  if !ok || len(arguments) != 2 ||
    arguments[0].Kind == shimast.KindSpreadElement || arguments[1].Kind == shimast.KindSpreadElement {
    return
  }
  if reference := stripParens(arguments[1]); method == "insertBefore" &&
    (reference.Kind == shimast.KindNullKeyword || identifierText(reference) == "undefined") {
    return
  }
  ctx.Report(node, "Prefer "+modern+" over `"+method+"`.")
}

func init() {
  Register(unicornPreferModernDomApis{})
}
