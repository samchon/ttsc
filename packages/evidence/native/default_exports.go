package evidence

import shimast "github.com/microsoft/typescript-go/shim/ast"

// Default aliases retain the named declaration's identity. Anonymous class
// and function declarations own the module's default identity directly.
func typeScriptDeclarationName(node *shimast.Node) string {
  if name := declarationName(node.Name()); name != "" {
    return name
  }
  if isDefaultExported(node) {
    return "default"
  }
  return ""
}

func collectDefaultExportBindings(statements *shimast.NodeList) map[string]exportedName {
  bindings := map[string]exportedName{}
  for _, statement := range statements.Nodes {
    if statement.Kind == shimast.KindExportAssignment {
      assignment := statement.AsExportAssignment()
      expression := assignment.Expression
      if !assignment.IsExportEquals && expression != nil && expression.Kind == shimast.KindIdentifier {
        local := declarationName(expression)
        bindings[local] = exportedName{Public: local}
      }
    }
    for _, exported := range localExports(statement) {
      if exported.Public != "default" {
        continue
      }
      typeOnly := exported.TypeOnly
      if previous, exists := bindings[exported.Local]; exists {
        typeOnly = typeOnly && previous.TypeOnly
      }
      bindings[exported.Local] = exportedName{Public: exported.Local, TypeOnly: typeOnly}
    }
  }
  return bindings
}
