package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

// providedDeclarations decides whether the declarations a file gives to the
// whole Program can have other types after some files changed. It follows the
// names those declarations use, through aliases, to the declarations that
// define them. Importing a changed file for another purpose is no dependency.
//
// A written type depends on the names in it. An inferred type can depend on
// anything its file imports, so it counts as changed when its file can reach a
// change. A name the checker cannot resolve counts as changed.
type providedDeclarations struct {
  checker *shimchecker.Checker
  // moved reports a file whose own declarations changed.
  moved func(*shimast.SourceFile) bool
  // reached reports a moved file or one that references such a file, directly
  // or transitively.
  reached func(*shimast.SourceFile) bool
  seen    map[*shimast.Node]struct{}
}

// depend reports whether a declaration file provides program-wide can have
// another type.
func (d *providedDeclarations) depend(file *shimast.SourceFile) bool {
  if file.Statements == nil {
    return false
  }
  whole := file.ExternalModuleIndicator == nil && file.CommonJSModuleIndicator == nil
  for _, statement := range file.Statements.Nodes {
    // `export as namespace` gives scripts everything the module exports.
    whole = whole || statement.Kind == shimast.KindNamespaceExportDeclaration
  }
  for _, statement := range file.Statements.Nodes {
    if !whole && !providesProgramWide(statement) {
      continue
    }
    switch statement.Kind {
    case shimast.KindVariableStatement, shimast.KindFunctionDeclaration, shimast.KindClassDeclaration,
      shimast.KindInterfaceDeclaration, shimast.KindTypeAliasDeclaration, shimast.KindEnumDeclaration,
      shimast.KindModuleDeclaration:
      if d.node(statement) {
        return true
      }
    case shimast.KindImportDeclaration, shimast.KindNamespaceExportDeclaration, shimast.KindEmptyStatement,
      shimast.KindExpressionStatement:
    case shimast.KindExportAssignment:
      if d.exportAssignment(statement) {
        return true
      }
    default:
      return true
    }
  }
  return false
}

// providesProgramWide reports whether a module's statement declares into the
// global scope or into another module.
func providesProgramWide(statement *shimast.Node) bool {
  if statement.Kind != shimast.KindModuleDeclaration {
    return false
  }
  module := statement.AsModuleDeclaration()
  return module.Keyword == shimast.KindGlobalKeyword || module.Name().Kind == shimast.KindStringLiteral
}

func (d *providedDeclarations) inferred(node *shimast.Node) bool {
  return d.reached(shimast.GetSourceFileOfNode(node))
}

// node follows every type node uses. It skips function bodies and the
// initializers of annotated names, which a written type hides.
func (d *providedDeclarations) node(node *shimast.Node) bool {
  if node == nil {
    return false
  }
  // A node under evaluation can only be reached again by its own name.
  if _, seen := d.seen[node]; seen {
    return false
  }
  d.seen[node] = struct{}{}
  switch node.Kind {
  case shimast.KindIdentifier:
    return d.name(node)
  case shimast.KindBlock, shimast.KindDecorator, shimast.KindJSDoc:
    return false
  case shimast.KindImportType:
    return d.importType(node)
  case shimast.KindTypePredicate:
    return d.node(node.Type())
  case shimast.KindExportDeclaration:
    return true
  case shimast.KindExportAssignment:
    return d.exportAssignment(node)
  case shimast.KindBindingElement:
    return d.inferred(node)
  case shimast.KindVariableDeclaration, shimast.KindPropertyDeclaration, shimast.KindParameter:
    if node.Type() != nil {
      return d.children(node, node.Initializer())
    }
    if initializer := node.Initializer(); initializer != nil && !isPlainLiteral(initializer) {
      return d.inferred(node)
    }
  case shimast.KindFunctionDeclaration, shimast.KindFunctionExpression, shimast.KindArrowFunction,
    shimast.KindMethodDeclaration, shimast.KindGetAccessor:
    if node.Type() == nil && node.Body() != nil {
      return d.inferred(node)
    }
    return d.children(node, node.Body())
  }
  return d.children(node, nil)
}

func (d *providedDeclarations) children(node, except *shimast.Node) bool {
  moved := false
  node.ForEachChild(func(child *shimast.Node) bool {
    moved = child != except && d.node(child)
    return moved
  })
  return moved
}

func isPlainLiteral(node *shimast.Node) bool {
  switch node.Kind {
  case shimast.KindNumericLiteral, shimast.KindStringLiteral, shimast.KindNoSubstitutionTemplateLiteral,
    shimast.KindBigIntLiteral, shimast.KindTrueKeyword, shimast.KindFalseKeyword, shimast.KindNullKeyword:
    return true
  }
  return false
}

func (d *providedDeclarations) exportAssignment(node *shimast.Node) bool {
  if expression := node.Expression(); expression != nil && expression.Kind == shimast.KindIdentifier {
    return d.name(expression)
  }
  return d.inferred(node)
}

// importType follows `import("./x").Name`. Without a qualifier it names the
// whole module.
func (d *providedDeclarations) importType(node *shimast.Node) bool {
  imported := node.AsImportTypeNode()
  argument := imported.Argument
  if argument == nil || argument.Kind != shimast.KindLiteralType {
    return true
  }
  module := d.moduleFile(argument.AsLiteralTypeNode().Literal)
  if module == nil || imported.Qualifier == nil {
    return true
  }
  if d.moved(module) {
    return true
  }
  first := imported.Qualifier
  for first.Kind == shimast.KindQualifiedName {
    first = first.AsQualifiedName().Left
  }
  symbol := d.checker.GetSymbolAtLocation(first)
  if symbol == nil || (!declaredIn(symbol, module) && d.reached(module)) {
    return true
  }
  if d.node(imported.Qualifier) {
    return true
  }
  if imported.TypeArguments != nil {
    for _, argument := range imported.TypeArguments.Nodes {
      if d.node(argument) {
        return true
      }
    }
  }
  return false
}

// moduleFile returns the file a module specifier resolves to, or nil when the
// module is ambient or unresolved.
func (d *providedDeclarations) moduleFile(specifier *shimast.Node) *shimast.SourceFile {
  if specifier == nil {
    return nil
  }
  symbol := d.checker.GetSymbolAtLocation(specifier)
  if symbol == nil {
    return nil
  }
  for _, declaration := range shimast.SymbolDeclarationsOf(symbol) {
    if declaration.Kind == shimast.KindSourceFile {
      return declaration.AsSourceFile()
    }
  }
  return nil
}

func declaredIn(symbol *shimast.Symbol, file *shimast.SourceFile) bool {
  for _, declaration := range shimast.SymbolDeclarationsOf(symbol) {
    if shimast.GetSourceFileOfNode(declaration) == file {
      return true
    }
  }
  return false
}

// name follows an identifier to its declarations. Every file the name passes
// through decides what it means, so a moved one settles the answer.
func (d *providedDeclarations) name(identifier *shimast.Node) bool {
  symbol := d.checker.GetSymbolAtLocation(identifier)
  if symbol == nil {
    // A name that declares something without a symbol, as a tuple label, names
    // nothing else.
    return identifier.Parent == nil || identifier.Parent.Name() != identifier
  }
  visited := make(map[*shimast.Symbol]struct{})
  for shimast.SymbolFlagsOf(symbol)&shimast.SymbolFlagsAlias != 0 {
    if _, cycle := visited[symbol]; cycle {
      return true
    }
    visited[symbol] = struct{}{}
    declarations := shimast.SymbolDeclarationsOf(symbol)
    if len(declarations) == 0 {
      return true
    }
    var module *shimast.SourceFile
    for _, declaration := range declarations {
      if d.moved(shimast.GetSourceFileOfNode(declaration)) {
        return true
      }
      specifier, external := aliasedModule(declaration)
      if !external {
        continue
      }
      if module = d.moduleFile(specifier); module == nil || d.moved(module) {
        return true
      }
    }
    next := d.checker.GetImmediateAliasedSymbol(symbol)
    if next == nil {
      return true
    }
    // The module passes the name on through `export *`, whose source any file
    // it references can change.
    if module != nil && !declaredIn(next, module) && d.reached(module) {
      return true
    }
    symbol = next
  }
  declarations := shimast.SymbolDeclarationsOf(symbol)
  if len(declarations) == 0 {
    return true
  }
  for _, declaration := range declarations {
    file := shimast.GetSourceFileOfNode(declaration)
    if file == nil {
      return true
    }
    if isBundledSourceFile(file) {
      continue
    }
    if d.moved(file) {
      return true
    }
    if declaration.Kind == shimast.KindSourceFile || declaration.Flags&shimast.NodeFlagsJavaScriptFile != 0 {
      if d.reached(file) {
        return true
      }
      continue
    }
    if d.node(declaration) {
      return true
    }
  }
  return false
}

// aliasedModule returns the module specifier an alias declaration reads from
// and whether it reads from another module at all.
func aliasedModule(declaration *shimast.Node) (*shimast.Node, bool) {
  for node := declaration; node != nil; node = node.Parent {
    switch node.Kind {
    case shimast.KindImportDeclaration, shimast.KindExportDeclaration:
      specifier := node.ModuleSpecifier()
      return specifier, specifier != nil
    case shimast.KindImportEqualsDeclaration:
      reference := node.AsImportEqualsDeclaration().ModuleReference
      if reference == nil || reference.Kind != shimast.KindExternalModuleReference {
        return nil, false
      }
      return reference.Expression(), true
    case shimast.KindSourceFile, shimast.KindExportAssignment:
      return nil, false
    }
  }
  return nil, false
}
