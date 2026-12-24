// unicorn/no-document-cookie: an assignment to `document.cookie` mixes
// name/value serialization, attribute handling and quoting into one string.
// The replacement is the async Cookie Store API (`cookieStore.set`) or a
// dedicated cookie wrapper; both take the attributes as data. Reading the
// property is not reported.
//
// `document` has to be the global, bare or as a member of the global object.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/no-document-cookie.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornNoDocumentCookie struct{}

func (unicornNoDocumentCookie) Name() string { return "unicorn/no-document-cookie" }
func (unicornNoDocumentCookie) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindPropertyAccessExpression, shimast.KindElementAccessExpression}
}
func (unicornNoDocumentCookie) Check(ctx *Context, node *shimast.Node) {
  if readsGlobalMember(ctx, node, "document", "cookie") && isWrittenReference(node) {
    ctx.Report(node, "Don't assign `document.cookie` directly; use the Cookie Store API or a wrapper.")
  }
}

func init() {
  Register(unicornNoDocumentCookie{})
}
