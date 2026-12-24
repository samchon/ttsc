// unicorn/no-invalid-fetch-options: passing a `body` together with a
// `GET` or `HEAD` `fetch()` call throws at runtime because the spec
// forbids a request body for those methods. The rule catches the
// mismatch at parse time so the throw never reaches production.
//
// AST-only: match the global `fetch(url, {...})` and `new Request(url, {...})`
// whose options hold a `body` other than `undefined` or `null` while the
// `method` is a literal `GET` / `HEAD` (case-insensitive) or is not given. A
// dynamic method and a spread that may bring one are left alone. Report on
// the call so the diagnostic lands at the offending site.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/no-invalid-fetch-options.md
package linthost

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type unicornNoInvalidFetchOptions struct{}

func (unicornNoInvalidFetchOptions) Name() string { return "unicorn/no-invalid-fetch-options" }
func (unicornNoInvalidFetchOptions) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression, shimast.KindNewExpression}
}
func (unicornNoInvalidFetchOptions) Check(ctx *Context, node *shimast.Node) {
  name := "fetch"
  if node.Kind == shimast.KindNewExpression {
    name = "Request"
  }
  if callee := stripParens(node.Expression()); identifierText(callee) != name || !namesGlobal(ctx, callee) {
    return
  }
  arguments := node.Arguments()
  if len(arguments) < 2 || arguments[0].Kind == shimast.KindSpreadElement {
    return
  }
  options := unwrapReferenceExpression(arguments[1])
  if options.Kind != shimast.KindObjectLiteralExpression {
    return
  }
  hasBody := false
  // `fetch` sends a GET when no method is given.
  bodyless := true
  for _, property := range options.AsObjectLiteralExpression().Properties.Nodes {
    if property.Kind == shimast.KindSpreadAssignment {
      bodyless = false
      continue
    }
    var value *shimast.Node
    if property.Kind == shimast.KindPropertyAssignment {
      value = stripParens(property.AsPropertyAssignment().Initializer)
    }
    switch key, _ := staticPropertyName(property.Name()); key {
    case "body":
      hasBody = value == nil || !isUndefinedLike(value) && value.Kind != shimast.KindNullKeyword
    case "method":
      method := strings.ToLower(stringLiteralText(value))
      bodyless = method == "get" || method == "head"
    }
  }
  if hasBody && bodyless {
    ctx.Report(node, "Don't pass `body` with GET/HEAD `fetch` — it throws at runtime.")
  }
}

func init() {
  Register(unicornNoInvalidFetchOptions{})
}
