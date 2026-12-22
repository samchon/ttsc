// unicorn/no-named-default: a named-import specifier that re-aliases the
// module's default export (`import { default as Foo } from "mod"`) does
// the same job as the dedicated default-import form `import Foo from "mod"`
// but obscures the intent — reviewers reading the named-import list have
// to notice the `default as` prefix to realize the binding is the
// module's default, not a named export named "default". `export { foo as
// default }` hides `export default foo` in the same way.
//
// `export { foo as default } from "mod"` has no shorter form, and neither has a
// type-only export, so both are left alone. The names match in their string
// form as well.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/no-named-default.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornNoNamedDefault struct{}

func (unicornNoNamedDefault) Name() string { return "unicorn/no-named-default" }
func (unicornNoNamedDefault) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindImportSpecifier, shimast.KindExportSpecifier}
}
func (unicornNoNamedDefault) Check(ctx *Context, node *shimast.Node) {
  if node.Kind == shimast.KindImportSpecifier {
    if imported := node.AsImportSpecifier().PropertyName; imported != nil && moduleExportNameText(imported) == "default" {
      ctx.Report(node, "Don't import a default export under a named alias — use `import X from \"...\"` instead.")
    }
    return
  }
  specifier := node.AsExportSpecifier()
  declaration := node.Parent.Parent.AsExportDeclaration()
  if specifier.PropertyName != nil && moduleExportNameText(specifier.Name()) == "default" &&
    declaration.ModuleSpecifier == nil && !declaration.IsTypeOnly && !specifier.IsTypeOnly {
    ctx.Report(node, "Don't export a default under a named alias — use `export default X` instead.")
  }
}

func init() {
  Register(unicornNoNamedDefault{})
}
