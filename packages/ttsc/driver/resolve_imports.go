package driver

import (
  "context"
  "weak"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"
)

// resolveImports has the checker resolve what the project's sources import
// while the trees still hold the specifiers the Program resolved. It runs
// before a linked plugin changes trees in place.
//
// The checker resolves an import when it is first asked, and looks it up by the
// text the specifier has then. A check asks for every import before the plugins
// run. An emit without a check does not, so an import whose specifier a plugin
// rewrote named no module, and its type became `any` without a finding
// (samchon/ttsc#2911). The same holds for each file a check leaves out, such as
// one under `// @ts-nocheck`.
//
// Files of a check that called markResolved cost one test each. Any other file
// has its imports resolved. Where the emit drops unused imports, the file is
// walked too, which can infer the type of a name whose property it reads. A file
// with an `import()` call is checked instead, since the type of that call lives
// in the declarations that use it. No finding of this pass is reported.
func (p *Program) resolveImports() {
  if p.TSProgram == nil || p.Checker == nil {
    return
  }
  // A pooled Program spread its check over several checkers. Plugins and the
  // transforms after them ask this one.
  checked := !p.pooled && p.resolved == weak.Make(p.TSProgram)
  options := p.TSProgram.Options()
  elides := !options.NoEmit.IsTrue() && !options.VerbatimModuleSyntax.IsTrue()
  resolver := p.Checker.NewEmitResolver(shimprinter.NewEmitContext())
  for _, file := range p.sourceFilesRaw() {
    if checked && !p.TSProgram.SkipTypeChecking(file, false) {
      continue
    }
    if !resolveFileImports(p.Checker, file) {
      p.Checker.GetDiagnostics(context.Background(), file)
      continue
    }
    // An import stays in the JavaScript when the authored source uses its
    // value, also where a plugin then removes that use. JavaScript sources keep
    // every import.
    if elides && file.Flags&shimast.NodeFlagsJavaScriptFile == 0 {
      resolver.MarkLinkedReferencesRecursively(file)
    }
  }
}

// markResolved records that this generation's checker resolved the imports of
// every file the compiler checks.
func (p *Program) markResolved() {
  p.resolved = weak.Make(p.TSProgram)
}

// resolveFileImports resolves the imports of file whose answer the checker
// keeps by itself. It reports whether those are all of them.
func resolveFileImports(checker *shimchecker.Checker, file *shimast.SourceFile) (complete bool) {
  complete = true
  for _, specifier := range file.Imports() {
    owner := specifier.Parent
    if owner != nil && (owner.Kind == shimast.KindLiteralType || owner.Kind == shimast.KindExternalModuleReference) {
      owner = owner.Parent
    }
    if owner == nil {
      continue
    }
    switch owner.Kind {
    case shimast.KindImportType:
      checker.GetTypeFromTypeNode(owner)
    case shimast.KindCallExpression:
      // `const name = require("…")` of a JavaScript source declares an alias.
      variable := owner.Parent
      if variable == nil || variable.Kind != shimast.KindVariableDeclaration || !resolveAliases(checker, variable) {
        complete = false
      }
    case shimast.KindExportDeclaration:
      if owner.AsExportDeclaration().ExportClause == nil {
        resolveExportStars(checker, owner.Parent)
      } else {
        resolveAliases(checker, owner)
      }
    default:
      resolveAliases(checker, owner)
    }
  }
  return complete
}

// resolveExportStars resolves every `export * from` of the module that holds
// one: a source file, or the block of an ambient module declaration.
func resolveExportStars(checker *shimchecker.Checker, module *shimast.Node) {
  if module != nil && module.Kind == shimast.KindModuleBlock {
    module = module.Parent
  }
  if module == nil || module.Symbol() == nil {
    return
  }
  checker.GetExportsOfModule(checker.GetSymbolOfDeclaration(module))
}

// resolveAliases resolves the target of every alias declared in node, and
// reports whether there was one.
func resolveAliases(checker *shimchecker.Checker, node *shimast.Node) (found bool) {
  if node.Symbol() != nil {
    symbol := checker.GetSymbolOfDeclaration(node)
    if symbol != nil && shimast.SymbolFlagsOf(symbol)&shimast.SymbolFlagsAlias != 0 {
      // The checker keeps the final target and the next one apart.
      checker.GetAliasedSymbol(symbol)
      checker.GetImmediateAliasedSymbol(symbol)
      found = true
    }
  }
  node.ForEachChild(func(child *shimast.Node) bool {
    found = resolveAliases(checker, child) || found
    return false
  })
  return found
}
