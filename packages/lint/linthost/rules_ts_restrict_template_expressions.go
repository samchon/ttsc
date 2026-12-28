// typescript/restrict-template-expressions: every interpolation inside a
// template literal coerces its value through `String()` at runtime, so
// non-string-friendly types silently render as `"[object Object]"`,
// `"null"`, or `"undefined"`. The rule requires each embedded expression
// to be statically known as `string`, `number`, `bigint`, `boolean`, or
// a union of those, or as a library object that prints its content (`RegExp`,
// `Error`, `URL`, `URLSearchParams`). Anything else (other objects, `null`,
// `undefined`, `void`) must be converted explicitly at the call site.
// typescript-eslint:
// https://typescript-eslint.io/rules/restrict-template-expressions/
package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

// restrictTemplateExpressions reports each `${expr}` span inside a
// template literal whose expression has a non-stringy static type.
//
// `any` / `unknown` / `never` pass through on purpose. They propagate
// from generic helpers and a strict rejection would explode the
// false-positive volume.
type restrictTemplateExpressions struct{}

func (restrictTemplateExpressions) Name() string {
  return "typescript/restrict-template-expressions"
}
func (restrictTemplateExpressions) NeedsTypeChecker() bool {
  return true
}
func (restrictTemplateExpressions) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindTemplateExpression}
}
func (restrictTemplateExpressions) Check(ctx *Context, node *shimast.Node) {
  // A tag function receives the values as they are.
  if isTaggedTemplateQuasi(node) {
    return
  }
  for _, span := range node.AsTemplateExpression().TemplateSpans.Nodes {
    value := span.Expression()
    if typeDescends(ctx.Checker, ctx.Checker.GetTypeAtLocation(value), func(part *shimchecker.Type) bool {
      return part.Flags()&restrictTemplateExpressionsAccepted != 0 ||
        typeIsLibraryInstance(ctx.Checker, part, "Error", "RegExp", "URL", "URLSearchParams")
    }) {
      continue
    }
    ctx.Report(value, "Template interpolations must be string-like (`string`, `number`, `bigint`, or `boolean`) — convert the value explicitly to avoid coercing to `\"[object Object]\"`, `\"null\"`, or `\"undefined\"`.")
  }
}

// restrictTemplateExpressionsAccepted are the types that are safe in a
// template-literal slot. The open types pass so that generic helpers do not
// light up everywhere.
const restrictTemplateExpressionsAccepted = typeFlagsOpen |
  shimchecker.TypeFlagsStringLike |
  shimchecker.TypeFlagsNumberLike |
  shimchecker.TypeFlagsBigIntLike |
  shimchecker.TypeFlagsBooleanLike

func init() {
  Register(restrictTemplateExpressions{})
}
