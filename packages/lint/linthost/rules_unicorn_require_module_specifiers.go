// unicorn/require-module-specifiers: `import {} from "x"` and
// `export {} from "x"` name a list and put nothing in it. Both are almost
// always what a refactor left over, and TypeScript drops such an import
// although it reads like a side-effect import.
//
// AST-only: visit every `ImportDeclaration` and `ExportDeclaration` and
// report an empty `{}`, also beside a default import. `import "x"` states a
// side effect, and `export {}` without a module marks the file as a module,
// so neither fires.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/require-module-specifiers.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornRequireModuleSpecifiers struct{}

func (unicornRequireModuleSpecifiers) Name() string {
  return "unicorn/require-module-specifiers"
}
func (unicornRequireModuleSpecifiers) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindImportDeclaration, shimast.KindExportDeclaration}
}
func (unicornRequireModuleSpecifiers) Check(ctx *Context, node *shimast.Node) {
  var specifiers *shimast.NodeList
  switch node.Kind {
  case shimast.KindImportDeclaration:
    clause := node.AsImportDeclaration().ImportClause
    if clause == nil {
      return
    }
    bindings := clause.AsImportClause().NamedBindings
    if bindings == nil || bindings.Kind != shimast.KindNamedImports {
      return
    }
    specifiers = bindings.AsNamedImports().Elements
  case shimast.KindExportDeclaration:
    declaration := node.AsExportDeclaration()
    if declaration.ModuleSpecifier == nil || declaration.ExportClause == nil ||
      declaration.ExportClause.Kind != shimast.KindNamedExports {
      return
    }
    specifiers = declaration.ExportClause.AsNamedExports().Elements
  }
  if specifiers != nil && len(specifiers.Nodes) == 0 {
    ctx.Report(node, "Empty import/export specifier list is not allowed.")
  }
}

func init() {
  Register(unicornRequireModuleSpecifiers{})
}
