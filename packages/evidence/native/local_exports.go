package evidence

import shimast "github.com/microsoft/typescript-go/shim/ast"

// localExport is one entry of an export list that names a declaration of its own
// module.
type localExport struct {
  Local string
  // Public is "default" for `export { x as default }`.
  Public string
  // TypeOnly holds for `export type { x }` and for `export { type x }`.
  TypeOnly bool
}

// localExports lists the entries of an export list in the order of the source,
// and nothing for another statement or a list that re-exports from a module.
//
// The result is a slice because one local may be exported under several names. A
// file legitimately named after a dropped name would be reported.
func localExports(statement *shimast.Node) []localExport {
  if statement.Kind != shimast.KindExportDeclaration {
    return nil
  }
  declaration := statement.AsExportDeclaration()
  if declaration.ModuleSpecifier != nil ||
    declaration.ExportClause == nil ||
    declaration.ExportClause.Kind != shimast.KindNamedExports {
    return nil
  }
  exports := []localExport{}
  for _, element := range declaration.ExportClause.AsNamedExports().Elements.Nodes {
    local, public := declarationName(element.PropertyNameOrName()), declarationName(element.Name())
    if local == "" || public == "" {
      continue
    }
    exports = append(exports, localExport{
      Local:    local,
      Public:   public,
      TypeOnly: declaration.IsTypeOnly || element.AsExportSpecifier().IsTypeOnly,
    })
  }
  return exports
}
