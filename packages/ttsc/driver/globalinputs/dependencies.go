package globalinputs

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

// Dependencies walks what the declarations a file gives to the whole Program
// depend on. It follows the names those declarations use, through aliases, to
// the declarations that define them. Importing a file for another purpose is
// no dependency.
//
// A written type depends on the names in it. An inferred type can depend on
// anything its file references, so it is reported through Closure. A name the
// checker cannot resolve is reported through Unknown.
//
// Each callback can end the walk by returning true, which Of then returns. A
// caller that collects files returns false. One value visits every declaration
// once, also over several calls, and is not safe for concurrent use.
//
// @evidence contracts/common.md#principled-implementation The checker that resolved the Program decides what each name means, and every file a name passes through is reported.
// @evidence contracts/common.md#clear-and-simple-design One walk serves a consumer that asks whether a change matters and one that lists the inputs; the callbacks hold the difference.
// @evidence contracts/common.md#prohibited-implementation-shortcuts An inferred type and an unresolved name are reported as wider dependencies, never as none.
// @evidence contracts/common.md#meaningful-documentation Native prose defines each kind of dependency, the stop rule and single use per declaration.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The walk reads parsed files and symbols and performs no native operation.
// @evidence contracts/performance.md#efficient-algorithms Only program-wide declarations and the declarations they name are visited, each at most once, without function bodies or initializers of annotated names.
// @evidence contracts/performance.md#reuse-equivalent-work Symbols and aliases come from the checker's own caches.
// @evidence contracts/performance.md#bound-retention-and-release-resources The visited set holds one node per declaration reached and leaves with the value.
type Dependencies struct {
  // Checker resolves names. It must belong to the files' Program.
  Checker *shimchecker.Checker
  // Names receives each file whose own declarations a name reads.
  Names func(*shimast.SourceFile) bool
  // Closure receives each file that counts with everything it references.
  Closure func(*shimast.SourceFile) bool
  // Unknown receives each file holding a name nothing resolves. Nil ends the
  // walk there.
  Unknown func(*shimast.SourceFile) bool
  seen    map[*shimast.Node]struct{}
}

// Of walks the declarations file provides program-wide and reports whether a
// callback ended the walk.
//
// @evidence contracts/common.md#principled-implementation Scripts and UMD modules provide every statement, other modules only their global and ambient module blocks.
// @evidence contracts/common.md#clear-and-simple-design Statement selection stays here and name resolution in the helpers.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A statement kind this walk does not know is reported as unknown.
// @evidence contracts/common.md#meaningful-documentation Native prose states the result.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The walk performs no native operation.
// @evidence contracts/performance.md#efficient-algorithms Statements are scanned once and only providing ones are followed.
// @evidence contracts/performance.md#reuse-equivalent-work Declarations an earlier call visited are not visited again.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Dependencies states what the walk keeps.
func (d *Dependencies) Of(file *shimast.SourceFile) bool {
  if d.seen == nil {
    d.seen = make(map[*shimast.Node]struct{})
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
      if d.unknown(statement) {
        return true
      }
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

func (d *Dependencies) unknown(node *shimast.Node) bool {
  if d.Unknown == nil {
    return true
  }
  return d.Unknown(shimast.GetSourceFileOfNode(node))
}

func isBundled(file *shimast.SourceFile) bool {
  return strings.HasPrefix(string(file.FileName()), "bundled:///")
}

func (d *Dependencies) inferred(node *shimast.Node) bool {
  return d.Closure(shimast.GetSourceFileOfNode(node))
}

// node follows every type node uses. It skips function bodies and the
// initializers of annotated names, which a written type hides.
func (d *Dependencies) node(node *shimast.Node) bool {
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
    return d.unknown(node)
  case shimast.KindExportAssignment:
    return d.exportAssignment(node)
  case shimast.KindBindingElement:
    return d.inferred(node)
  case shimast.KindVariableDeclaration, shimast.KindPropertyDeclaration, shimast.KindParameter:
    if node.Type() != nil {
      return d.children(node, node.Initializer())
    }
    if initializer := node.Initializer(); initializer != nil {
      if !isPlainLiteral(initializer) {
        return d.inferred(node)
      }
    } else if node.Kind == shimast.KindPropertyDeclaration && classCanAssign(node) {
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

func (d *Dependencies) children(node, except *shimast.Node) bool {
  moved := false
  node.ForEachChild(func(child *shimast.Node) bool {
    moved = child != except && d.node(child)
    return moved
  })
  return moved
}

// classCanAssign reports whether the checker infers a property without a type
// and an initializer from assignments: those of the constructor, or for a
// static property those of the static blocks.
func classCanAssign(property *shimast.Node) bool {
  if property.ModifierFlags()&shimast.ModifierFlagsStatic == 0 {
    return shimast.FindConstructorDeclaration(property.Parent) != nil
  }
  for _, member := range property.Parent.Members() {
    if member.Kind == shimast.KindClassStaticBlockDeclaration {
      return true
    }
  }
  return false
}

func isPlainLiteral(node *shimast.Node) bool {
  switch node.Kind {
  case shimast.KindNumericLiteral, shimast.KindStringLiteral, shimast.KindNoSubstitutionTemplateLiteral,
    shimast.KindBigIntLiteral, shimast.KindTrueKeyword, shimast.KindFalseKeyword, shimast.KindNullKeyword:
    return true
  }
  return false
}

func (d *Dependencies) exportAssignment(node *shimast.Node) bool {
  if expression := node.Expression(); expression != nil && expression.Kind == shimast.KindIdentifier {
    return d.name(expression)
  }
  return d.inferred(node)
}

// importType follows `import("./x").Name`. Without a qualifier it names the
// whole module.
func (d *Dependencies) importType(node *shimast.Node) bool {
  imported := node.AsImportTypeNode()
  argument := imported.Argument
  if argument == nil || argument.Kind != shimast.KindLiteralType {
    return d.unknown(node)
  }
  module := d.moduleFile(argument.AsLiteralTypeNode().Literal)
  if module == nil || imported.Qualifier == nil {
    return d.unknown(node)
  }
  if d.Names(module) {
    return true
  }
  symbol := d.Checker.GetSymbolAtLocation(firstName(imported.Qualifier))
  if symbol == nil {
    return d.unknown(node)
  }
  if !declaredIn(symbol, module) && d.Closure(module) {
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
func (d *Dependencies) moduleFile(specifier *shimast.Node) *shimast.SourceFile {
  symbol := d.Checker.GetSymbolAtLocation(specifier)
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
func (d *Dependencies) name(identifier *shimast.Node) bool {
  symbol := d.Checker.GetSymbolAtLocation(identifier)
  if symbol == nil {
    // A name that declares something without a symbol, as a tuple label, names
    // nothing else.
    return (identifier.Parent == nil || identifier.Parent.Name() != identifier) && d.unknown(identifier)
  }
  visited := make(map[*shimast.Symbol]struct{})
  for shimast.SymbolFlagsOf(symbol)&shimast.SymbolFlagsAlias != 0 {
    if _, cycle := visited[symbol]; cycle {
      return d.unknown(identifier)
    }
    visited[symbol] = struct{}{}
    declarations := shimast.SymbolDeclarationsOf(symbol)
    if len(declarations) == 0 {
      return d.unknown(identifier)
    }
    var module *shimast.SourceFile
    for _, declaration := range declarations {
      if d.Names(shimast.GetSourceFileOfNode(declaration)) {
        return true
      }
      source, external := aliasSource(declaration)
      if !external {
        // `import A = B.C` and `export default B.C` read B on the way to C.
        if d.node(source) {
          return true
        }
        // A CommonJS form reads modules that no declaration here names.
        commonJS := source == nil && declaration.Kind != shimast.KindExportSpecifier && declaration.Flags&shimast.NodeFlagsJavaScriptFile != 0
        if commonJS && d.Closure(shimast.GetSourceFileOfNode(declaration)) {
          return true
        }
        continue
      }
      if module = d.moduleFile(source); module == nil {
        return d.unknown(identifier)
      }
      if d.Names(module) {
        return true
      }
    }
    next := d.Checker.GetImmediateAliasedSymbol(symbol)
    if next == nil {
      return d.unknown(identifier)
    }
    // The module passes the name on through `export *`, whose source any file
    // it references can change.
    if module != nil && !declaredIn(next, module) && d.Closure(module) {
      return true
    }
    symbol = next
  }
  declarations := shimast.SymbolDeclarationsOf(symbol)
  if len(declarations) == 0 {
    return d.unknown(identifier)
  }
  for _, declaration := range declarations {
    file := shimast.GetSourceFileOfNode(declaration)
    if file == nil {
      return d.unknown(identifier)
    }
    if isBundled(file) {
      continue
    }
    if d.Names(file) {
      return true
    }
    if declaration.Kind == shimast.KindSourceFile || declaration.Flags&shimast.NodeFlagsJavaScriptFile != 0 {
      if d.Closure(file) {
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

// firstName returns the name a dotted name begins with.
func firstName(name *shimast.Node) *shimast.Node {
  for {
    switch name.Kind {
    case shimast.KindQualifiedName:
      name = name.AsQualifiedName().Left
    case shimast.KindPropertyAccessExpression:
      name = name.Expression()
    default:
      return name
    }
  }
}

// aliasSource returns what an alias declaration reads its target from: the
// specifier of another module, for which it also returns true, or the first
// name of the expression it stands for. It is nil for `export { name }`.
func aliasSource(declaration *shimast.Node) (*shimast.Node, bool) {
  for node := declaration; ; node = node.Parent {
    switch node.Kind {
    case shimast.KindImportDeclaration, shimast.KindExportDeclaration:
      specifier := node.ModuleSpecifier()
      return specifier, specifier != nil
    case shimast.KindImportEqualsDeclaration:
      reference := node.AsImportEqualsDeclaration().ModuleReference
      if reference.Kind != shimast.KindExternalModuleReference {
        return firstName(reference), false
      }
      return reference.Expression(), true
    case shimast.KindExportAssignment:
      return firstName(node.Expression()), false
    case shimast.KindSourceFile:
      return nil, false
    }
  }
}
