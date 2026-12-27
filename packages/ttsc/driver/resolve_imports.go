package driver

import (
  "context"
  "slices"
  "weak"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"
)

// A mutating check can precede declaration preparation (#3536). Resolve
// re-exports in the same scope as imports, before restoring earlier edits.
func (p *Program) prepareLinkedHooks(apply bool) func() {
  // A check, apply or emit can leave partial edits even when it fails.
  edited := p.transformed
  p.transformed = true
  defer p.checkImports()()
  p.resolveImports(edited)
  if apply {
    return p.resolveReexports()
  }
  return nil
}

// An earlier hook already resolved the imports and marked re-exports. Do
// not repeat a checker walk over trees the binder has never seen (#3544).
func (p *Program) prepareEmitHooks() func() {
  if !p.transformed {
    return p.prepareLinkedHooks(true)
  }
  defer p.checkImports()()
  p.imports = nil
  for file := range p.eachSourceFile {
    p.rememberModuleNames(file.Imports())
    p.rememberModuleNames(file.ModuleAugmentations)
  }
  return func() {}
}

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
// A prior mutating check can have edited the trees. Every import was resolved
// before it, and a second walk would meet declarations the binder never saw
// (#3554). Then only remember every name the next hook can change. After the
// hook, keepChangedImports retains only those that differ.
//
// Files of a check that called markResolved need no further resolution.
// Where the emit drops unused imports, an unchecked file is
// walked too, which can infer the type of a name whose property it reads. A file
// with an `import()` call is checked instead, since the type of that call lives
// in the declarations that use it. No finding of this pass is reported.
func (p *Program) resolveImports(edited bool) {
  if p.TSProgram == nil || p.Checker == nil {
    return
  }
  p.imports = nil
  p.usedForEmit = weak.Make(p.TSProgram)
  // A pooled Program spread its check over several checkers. Plugins and the
  // transforms after them ask this one.
  checked := !p.pooled && p.resolved == weak.Make(p.TSProgram)
  options := p.TSProgram.Options()
  elides := !options.NoEmit.IsTrue() && !options.VerbatimModuleSyntax.IsTrue()
  resolver := p.Checker.NewEmitResolver(shimprinter.NewEmitContext())
  for file := range p.eachSourceFile {
    p.rememberModuleNames(file.Imports())
    p.rememberModuleNames(file.ModuleAugmentations)
    if edited || checked && !p.TSProgram.SkipTypeChecking(file, false) {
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

// TypeScript-Go resolves string augmentations alongside imports. An
// identifier such as the name in declare global has no module lookup.
func (p *Program) rememberModuleNames(nodes []*shimast.Node) {
  for _, node := range nodes {
    var text *string
    switch node.Kind {
    case shimast.KindStringLiteral:
      text = &node.AsStringLiteral().Text
    case shimast.KindNoSubstitutionTemplateLiteral:
      text = &node.AsNoSubstitutionTemplateLiteral().Text
    default:
      continue
    }
    p.imports = append(p.imports, importSpelling{node, text, *text, node.Loc})
  }
}

// An in-place rewrite changes the text a new checker looks up, and can also
// remove the source range it needs to report an error (#2911, #3517).
type importSpelling struct {
  node  *shimast.Node
  text  *string
  value string
  loc   shimcore.TextRange
}

func (p *Program) keepChangedImports() {
  changed := slices.DeleteFunc(p.imports, func(name importSpelling) bool {
    return *name.text == name.value && name.node.Loc == name.loc
  })
  if len(changed) == 0 {
    p.imports = nil
  } else if len(changed) != len(p.imports) {
    p.imports = slices.Clone(changed)
  }
}

// A diagnostic pass runs serially with linked hooks and writers. Only the
// compiler reads the parsed spellings. Restore the plugin output before any
// callback or write, even if the query fails.
func (p *Program) checkImports() func() {
  names := p.imports
  if len(names) == 0 {
    return func() {}
  }
  swap := func() {
    for i := range names {
      name := &names[i]
      *name.text, name.value = name.value, *name.text
      name.node.Loc, name.loc = name.loc, name.node.Loc
    }
  }
  swap()
  return swap
}

// The declaration transformer resolves a named import again after filtering
// its bindings (#3544). Let the same resolver decide augmentation with the
// parsed name. A declaration check completes late visibility marks, including
// aliases exposed by inferred types. Only an import without any visible
// binding can become a side-effect import. Keep the clause for JavaScript.
func (p *Program) declarationImports(program *shimcompiler.Program, emit shimcompiler.EmitOptions) func() {
  if len(p.imports) == 0 || emit.EmitOnly == shimcompiler.EmitOnlyJs ||
    emit.EmitOnly != shimcompiler.EmitOnlyBuilderSignature && !program.Options().GetEmitDeclarations() {
    return nil
  }
  ctx := context.Background()
  checker := p.Checker
  if program != p.TSProgram {
    var done func()
    checker, done = program.GetTypeChecker(ctx)
    defer done()
  }
  resolver := checker.NewEmitResolver(shimprinter.NewEmitContext())
  type edit struct {
    decl             *shimast.ImportDeclaration
    clause, original *shimast.Node
    parsed           *shimast.Node
  }
  var required []edit
  func() {
    defer p.checkImports()()
    var checked *shimast.SourceFile
    for _, name := range p.imports {
      owner := name.node.Parent
      if owner == nil || owner.Kind != shimast.KindImportDeclaration && owner.Kind != shimast.KindJSImportDeclaration {
        continue
      }
      decl := owner.AsImportDeclaration()
      if decl.ModuleSpecifier != name.node || decl.ImportClause == nil {
        continue
      }
      clause := decl.ImportClause.AsImportClause()
      if clause.NamedBindings == nil || clause.NamedBindings.Kind != shimast.KindNamedImports {
        continue
      }
      file := shimast.GetSourceFileOfNode(owner)
      if file == nil || emit.TargetSourceFiles != nil && !slices.Contains(emit.TargetSourceFiles, file) ||
        !resolver.IsImportRequiredByAugmentation(decl) {
        continue
      }
      // The capture visits one file's imports together. The gate may
      // already have populated this file's declaration diagnostic cache.
      if file != checked {
        program.GetDeclarationDiagnostics(ctx, file)
        checked = file
      }
      if clause.Name() != nil && resolver.IsDeclarationVisible(decl.ImportClause) ||
        slices.ContainsFunc(clause.NamedBindings.Elements(), resolver.IsDeclarationVisible) {
        continue
      }
      change := edit{decl: decl, clause: decl.ImportClause, original: name.node}
      if program.Options().IsolatedDeclarations.IsTrue() {
        // Here the compiler must report the unsupported augmentation.
        // Give that declaration its parsed target to preserve TS9026.
        factory := shimast.NewNodeFactory(shimast.NodeFactoryHooks{})
        change.parsed = factory.NewStringLiteral(*name.text, 0)
        change.parsed.Parent, change.parsed.Loc = owner, name.node.Loc
      }
      required = append(required, change)
    }
  }()
  required = slices.DeleteFunc(required, func(change edit) bool {
    return resolver.IsImportRequiredByAugmentation(change.decl)
  })
  if len(required) == 0 {
    return nil
  }
  for _, change := range required {
    if change.parsed != nil {
      change.decl.ModuleSpecifier = change.parsed
    } else {
      change.decl.ImportClause = nil
    }
  }
  return func() {
    for _, change := range required {
      change.decl.ImportClause, change.decl.ModuleSpecifier = change.clause, change.original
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
