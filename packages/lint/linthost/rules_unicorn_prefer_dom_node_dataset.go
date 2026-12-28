// unicorn/prefer-dom-node-dataset: `Element#dataset` exposes every
// `data-*` attribute as a typed string property, including coordinated
// kebab-case → camelCase mapping and conversion to/from values. Reaching
// for `getAttribute("data-foo")` or `setAttribute("data-foo", …)`
// reintroduces string-key bookkeeping the platform already covers.
//
// AST-only: visit each `CallExpression`, match a property-access callee
// whose method identifier is `getAttribute`, `setAttribute`, `removeAttribute`
// or `hasAttribute`, called with the number of arguments it takes, and fire
// when the first argument is a `StringLiteral` whose text starts with
// `data-` in any letter case. The literal-prefix gate isolates the
// data-attribute path from every other attribute the same methods reach.
//
// An awaited `getAttribute` belongs to a browser driver, whose elements have no
// `dataset`. Only a read by `getAttribute` has a `dataset` form behind `?.`.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-dom-node-dataset.md
package linthost

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type unicornPreferDomNodeDataset struct{}

func (unicornPreferDomNodeDataset) Name() string { return "unicorn/prefer-dom-node-dataset" }
func (unicornPreferDomNodeDataset) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (unicornPreferDomNodeDataset) Check(ctx *Context, node *shimast.Node) {
  _, method, ok := propertyAccessParts(node.Expression())
  if !ok || hasQuestionDot(node) {
    return
  }
  count := 1
  switch method {
  case "getAttribute":
    if _, parent := outsideWrappers(node); parent != nil && parent.Kind == shimast.KindAwaitExpression {
      return
    }
  case "setAttribute":
    count = 2
  case "removeAttribute", "hasAttribute":
  default:
    return
  }
  if method != "getAttribute" && hasQuestionDot(stripParens(node.Expression())) {
    return
  }
  arguments := node.Arguments()
  if len(arguments) != count || arguments[0].Kind != shimast.KindStringLiteral ||
    !strings.HasPrefix(strings.ToLower(stringLiteralText(arguments[0])), "data-") {
    return
  }
  ctx.Report(node, "Prefer `.dataset` over `"+method+"` for `data-*` attributes.")
}

func init() {
  Register(unicornPreferDomNodeDataset{})
}
