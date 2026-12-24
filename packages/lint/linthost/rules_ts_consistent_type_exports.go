// typescript/consistent-type-exports: an export of names that are only types
// belongs into `export type`. Without the modifier the import side sees a value
// re-export, and a transpiler that reads one file keeps a runtime binding for
// what is a compile-time-only symbol.
// https://typescript-eslint.io/rules/consistent-type-exports/
package linthost

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// consistentTypeExports asks the Checker what every exported name stands for,
// so a name of this file, an imported one and a re-export of another module are
// judged alike. A module or name that does not resolve is left alone.
type consistentTypeExports struct{}

func (consistentTypeExports) Name() string           { return "typescript/consistent-type-exports" }
func (consistentTypeExports) NeedsTypeChecker() bool { return true }
func (consistentTypeExports) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindExportDeclaration}
}
func (consistentTypeExports) Check(ctx *Context, node *shimast.Node) {
  if ctx.Checker == nil || node.Flags&shimast.NodeFlagsJavaScriptFile != 0 {
    return
  }
  decl := node.AsExportDeclaration()
  if decl == nil || decl.IsTypeOnly {
    return
  }
  if decl.ExportClause == nil || decl.ExportClause.Kind != shimast.KindNamedExports {
    if consistentTypeExportsModuleHasOnlyTypes(ctx, decl.ModuleSpecifier) {
      ctx.Report(node, "The module exports only types — use `export type *`.")
    }
    return
  }
  named := decl.ExportClause.AsNamedExports()
  if named == nil || named.Elements == nil {
    return
  }
  values := false
  var types []string
  for _, element := range named.Elements.Nodes {
    specifier := element.AsExportSpecifier()
    if specifier == nil || specifier.IsTypeOnly {
      continue
    }
    if consistentTypeExportsIsType(ctx, element.Symbol()) {
      types = append(types, "`"+nodeText(ctx.File, specifier.Name())+"`")
    } else {
      values = true
    }
  }
  switch {
  case len(types) == 0:
  case values:
    ctx.Report(node, "Only types stand behind "+strings.Join(types, ", ")+" — move them to an `export type { ... }`.")
  default:
    ctx.Report(node, "All exported names are types — use `export type { ... }`.")
  }
}

// consistentTypeExportsModuleHasOnlyTypes reports whether specifier names a
// module that exports types and nothing else.
func consistentTypeExportsModuleHasOnlyTypes(ctx *Context, specifier *shimast.Node) bool {
  if specifier == nil {
    return false
  }
  module := ctx.Checker.GetSymbolAtLocation(specifier)
  if module == nil {
    return false
  }
  exports := ctx.Checker.GetExportsOfModule(module)
  for _, symbol := range exports {
    if !consistentTypeExportsIsType(ctx, symbol) {
      return false
    }
  }
  return len(exports) != 0
}

// consistentTypeExportsIsType reports whether symbol, or the one it is an alias
// of, has no value.
func consistentTypeExportsIsType(ctx *Context, symbol *shimast.Symbol) bool {
  if symbol != nil && shimast.SymbolFlagsOf(symbol)&shimast.SymbolFlagsAlias != 0 {
    symbol = ctx.Checker.GetAliasedSymbol(symbol)
  }
  return symbol != nil && shimast.SymbolFlagsOf(symbol)&shimast.SymbolFlagsValue == 0
}

func init() {
  Register(consistentTypeExports{})
}
