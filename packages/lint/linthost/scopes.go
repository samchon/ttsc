// The lexical scopes of a file: which declaration a name reads where it stands,
// which places write to that declaration, and which functions capture it.
//
// One walk collects the scopes with their bindings, and the rules of a file share
// the collection. It reads syntax only. Ambient bodies and the parameters of a
// signature without a body bind nothing here.
package linthost

import (
  "slices"
  "sync"
  "sync/atomic"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// shadowScope is one lexical scope. hoists marks the ones that take in the
// `var` declarations of the blocks below them. names holds the values, and types
// the names that no value has: of a type alias, an interface, a type parameter
// (also one of `infer`) and a type-only import. Most scopes declare nothing, and
// both maps are nil in them. The scope of a function has the body of that function.
type shadowScope struct {
  parent *shadowScope
  names  map[string]*shadowBinding
  types  map[string]*shadowBinding
  body   *shimast.Node
  hoists bool
}

// declared returns the declaration of name in the scope. A value comes before a
// type of that name.
func (scope *shadowScope) declared(name string) *shadowBinding {
  if value := scope.names[name]; value != nil {
    return value
  }
  return scope.types[name]
}

// shadowBinding is the first declaration of a name in its scope, as a value or as
// a type.
type shadowBinding struct {
  name        *shimast.Node
  declaration *shimast.Node
  scope       *shadowScope
  isType      bool
}

type shadowCollector struct {
  scope *shadowScope
  // bindings holds the values and the types of the file.
  bindings   []*shadowBinding
  visitChild func(*shimast.Node) bool
  // opened holds the innermost scope each node opens. A part that does not see
  // the names of the node it belongs to has the scope around that node: a
  // decorator, a computed name, and all of a conditional type but the true branch.
  opened map[*shimast.Node]*shadowScope
}

type lexicalScopesKey struct{}

type sharedFileScopes struct {
  once   sync.Once
  scopes *shadowCollector
}

func (s *sharedFileScopes) get(file *shimast.SourceFile) *shadowCollector {
  s.once.Do(func() { s.scopes = collectLexicalScopes(file.AsNode()) })
  return s.scopes
}

// lexicalScopesOf returns the scopes of the file that holds node. The rules of a
// file share one collection, so none may change it.
func lexicalScopesOf(ctx *Context, node *shimast.Node) *shadowCollector {
  if cached, ok := ctx.fileValue(lexicalScopesKey{}); ok {
    return cached.(*shadowCollector)
  }
  var collector *shadowCollector
  if ctx.shared != nil {
    collector = ctx.shared.scopes.get(ctx.File)
  } else {
    for node.Parent != nil {
      node = node.Parent
    }
    collector = collectLexicalScopes(node)
  }
  ctx.setFileValue(lexicalScopesKey{}, collector)
  return collector
}

func collectLexicalScopes(file *shimast.Node) *shadowCollector {
  collector := &shadowCollector{opened: map[*shimast.Node]*shadowScope{}}
  collector.visitChild = func(child *shimast.Node) bool {
    collector.walk(child)
    return false
  }
  collector.open(file, true)
  file.ForEachChild(collector.visitChild)
  return collector
}

// bindingOf returns the declaration whose value the identifier reads, or nil
// when no code of the file declares one.
func (collector *shadowCollector) bindingOf(identifier *shimast.Node) *shadowBinding {
  return collector.bindingNamed(identifier, identifierText(identifier))
}

// bindingNamed returns the declaration that name would read where node stands.
func (collector *shadowCollector) bindingNamed(node *shimast.Node, name string) *shadowBinding {
  for scope := collector.scopeAround(node); scope != nil; scope = scope.parent {
    if binding := scope.names[name]; binding != nil && binding.reaches(node) {
      return binding
    }
  }
  return nil
}

// bindingMeantBy returns the declaration that the identifier stands for as a
// value, a type or a namespace, or nil when the scopes hold none. It passes over
// a declaration of the name that lacks the meaning. It also passes over
// `import a = b.c`, whose meaning lies in b: a use of that name is taken for one
// of the declaration around it.
func (collector *shadowCollector) bindingMeantBy(identifier *shimast.Node) *shadowBinding {
  name, asked := identifierText(identifier), meaningAskedBy(identifier)
  for scope := collector.scopeAround(identifier); scope != nil; scope = scope.parent {
    for _, binding := range [...]*shadowBinding{scope.names[name], scope.types[name]} {
      if binding != nil && binding.declaration.Kind != shimast.KindImportEqualsDeclaration &&
        binding.meaning()&asked != 0 && binding.reaches(identifier) {
        return binding
      }
    }
  }
  return nil
}

// reaches reports whether node, which stands in the scope of the binding, can
// read it. The parameters and the return type of a function know no name that
// its body declares.
func (binding *shadowBinding) reaches(node *shimast.Node) bool {
  body := binding.scope.body
  return body == nil || node.End() > body.Pos() || binding.name.Pos() < body.Pos()
}

// nameMeaning is a set of the things that one name can stand for at a time.
type nameMeaning uint8

const (
  valueMeaning nameMeaning = 1 << iota
  typeMeaning
  namespaceMeaning
  anyMeaning = valueMeaning | typeMeaning | namespaceMeaning
)

// meaning returns what the name of the binding stands for. An import has every
// meaning, since only its module could tell.
func (binding *shadowBinding) meaning() nameMeaning {
  switch binding.declaration.Kind {
  case shimast.KindImportClause, shimast.KindNamespaceImport, shimast.KindImportSpecifier,
    shimast.KindImportEqualsDeclaration, shimast.KindEnumDeclaration:
    return anyMeaning
  case shimast.KindClassDeclaration, shimast.KindClassExpression:
    return valueMeaning | typeMeaning
  case shimast.KindModuleDeclaration:
    if namespaceHoldsCode(binding.declaration) {
      return valueMeaning | namespaceMeaning
    }
    return namespaceMeaning
  case shimast.KindTypeAliasDeclaration, shimast.KindInterfaceDeclaration, shimast.KindTypeParameter:
    return typeMeaning
  }
  return valueMeaning
}

// meaningAskedBy returns the meanings of which the place of an identifier takes
// the nearest. `typeof a` asks for a value, and `a.B` as a type for a namespace,
// as `import b = a` does.
func meaningAskedBy(identifier *shimast.Node) nameMeaning {
  whole := identifier
  for parent := whole.Parent; parent.Kind == shimast.KindQualifiedName && parent.AsQualifiedName().Left == whole ||
    parent.Kind == shimast.KindPropertyAccessExpression && parent.Expression() == whole; parent = whole.Parent {
    whole = parent
  }
  parent := whole.Parent
  switch {
  case parent.Kind == shimast.KindImportEqualsDeclaration:
    return namespaceMeaning
  case whole != identifier:
    if shimast.IsPartOfTypeNode(whole) {
      return namespaceMeaning
    }
  case parent.Kind == shimast.KindExportSpecifier, parent.Kind == shimast.KindExportAssignment:
    return anyMeaning
  case parent.Kind != shimast.KindTypePredicate && shimast.IsPartOfTypeNode(identifier):
    return typeMeaning
  }
  return valueMeaning
}

// scopeAround returns the innermost scope that holds node.
func (collector *shadowCollector) scopeAround(node *shimast.Node) *shadowScope {
  for node = node.Parent; node != nil; node = node.Parent {
    if scope := collector.opened[node]; scope != nil {
      return scope
    }
  }
  return nil
}

// ownerOfHead returns the node whose own names a decorator or a computed name
// does not see. Its code runs before the function or class exists: the `a` in
// `[a](a) {}`, `@a m(a) {}` and `m(@a a) {}` is not the parameter.
func ownerOfHead(node *shimast.Node) *shimast.Node {
  if owner := node.Parent; owner.Kind != shimast.KindParameter {
    return owner
  }
  return node.Parent.Parent
}

// scopeOfHead returns the scope that the code of a decorator or a computed name
// reads, when the node that it belongs to opens one of its own, and nil else.
func (collector *shadowCollector) scopeOfHead(node *shimast.Node) *shadowScope {
  owner := ownerOfHead(node)
  if collector.opened[owner] == nil {
    return nil
  }
  return collector.scopeAround(owner)
}

type bindingWritesKey struct{}

// writesTo returns the identifiers by which the file writes to binding after its
// declaration. The first question collects the writes to every binding.
func writesTo(ctx *Context, binding *shadowBinding) []*shimast.Node {
  if cached, ok := ctx.fileValue(bindingWritesKey{}); ok {
    return cached.(map[*shadowBinding][]*shimast.Node)[binding]
  }
  scopes := lexicalScopesOf(ctx, binding.name)
  writes := map[*shadowBinding][]*shimast.Node{}
  forEachFileNodeOf(ctx, writeKinds, func(node *shimast.Node) {
    for _, target := range writeTargetIdentifiers(node) {
      if written := scopes.bindingOf(target); written != nil {
        writes[written] = append(writes[written], target)
      }
    }
  })
  ctx.setFileValue(bindingWritesKey{}, writes)
  return writes[binding]
}

// capturedRead is a read in a function of a binding that a function around it
// declares.
type capturedRead struct {
  reference *shimast.Node
  binding   *shadowBinding
}

// capturedReads returns what fn, with the functions inside it, takes from the
// functions around it: the first read of each binding, in source order. Globals,
// imports and other bindings of the module are not captured: no call gives them
// a new value.
func capturedReads(ctx *Context, fn *shimast.Node) []capturedRead {
  seen := map[*shadowBinding]bool{}
  return slices.DeleteFunc(allCapturedReads(ctx, fn), func(read capturedRead) bool {
    repeated := seen[read.binding]
    seen[read.binding] = true
    return repeated
  })
}

// allCapturedReads returns every read that capturedReads takes the first of.
func allCapturedReads(ctx *Context, fn *shimast.Node) []capturedRead {
  scopes := lexicalScopesOf(ctx, fn)
  var reads []capturedRead
  walkDescendants(fn, func(node *shimast.Node) {
    if !isValueReference(node) {
      return
    }
    binding := scopes.bindingOf(node)
    if binding != nil && !nodeHolds(fn, binding.declaration) && nearestFunction(binding.declaration) != nil {
      reads = append(reads, capturedRead{reference: node, binding: binding})
    }
  })
  return reads
}

type variableReadsKey struct{}

// variableReadsCollectCount counts the collections. A test requires one for each
// file, whatever the number of promises it keeps in variables.
var variableReadsCollectCount atomic.Int64

// variableReadsOf returns the places that read or write each variable of the
// file by its name.
func variableReadsOf(ctx *Context) map[*shadowBinding][]*shimast.Node {
  if cached, ok := ctx.fileValue(variableReadsKey{}); ok {
    return cached.(map[*shadowBinding][]*shimast.Node)
  }
  variableReadsCollectCount.Add(1)
  reads := map[*shadowBinding][]*shimast.Node{}
  forEachFileNode(ctx, shimast.KindIdentifier, func(node *shimast.Node) {
    if !isValueReference(node) {
      return
    }
    binding := lexicalScopesOf(ctx, node).bindingOf(node)
    if binding != nil && binding.declaration.Kind == shimast.KindVariableDeclaration {
      reads[binding] = append(reads[binding], node)
    }
  })
  ctx.setFileValue(variableReadsKey{}, reads)
  return reads
}

// open makes a new scope of node the current one and returns the one around it,
// which the caller restores.
func (collector *shadowCollector) open(node *shimast.Node, hoists bool) *shadowScope {
  outer := collector.scope
  collector.scope = &shadowScope{parent: outer, hoists: hoists}
  collector.opened[node] = collector.scope
  return outer
}

// inside collects the children of node in a new scope of node.
func (collector *shadowCollector) inside(node *shimast.Node, hoists bool) {
  outer := collector.open(node, hoists)
  node.ForEachChild(collector.visitChild)
  collector.scope = outer
}

// declarePattern declares every name of a binding name in the current scope.
func (collector *shadowCollector) declarePattern(pattern, declaration *shimast.Node) {
  for _, name := range bindingIdentifierNodes(pattern) {
    collector.declare(collector.scope, name, declaration)
  }
}

// declare records the first declaration of a name in scope. A namespace merges
// into a class, function or enum of its name, so it gives way to them.
func (collector *shadowCollector) declare(scope *shadowScope, name, declaration *shimast.Node) {
  text := identifierText(name)
  if text == "" || text == "this" {
    return
  }
  if first := scope.names[text]; first != nil && first.declaration.Kind != shimast.KindModuleDeclaration {
    return
  }
  binding := &shadowBinding{name: name, declaration: declaration, scope: scope}
  if scope.names == nil {
    scope.names = map[string]*shadowBinding{}
  }
  scope.names[text] = binding
  collector.bindings = append(collector.bindings, binding)
}

// declareType records the first declaration in scope of a name that is no value.
func (collector *shadowCollector) declareType(scope *shadowScope, name, declaration *shimast.Node) {
  text := identifierText(name)
  if text == "" || scope.types[text] != nil {
    return
  }
  binding := &shadowBinding{name: name, declaration: declaration, scope: scope, isType: true}
  if scope.types == nil {
    scope.types = map[string]*shadowBinding{}
  }
  scope.types[text] = binding
  collector.bindings = append(collector.bindings, binding)
}

// declareTypes records type parameters in the current scope.
func (collector *shadowCollector) declareTypes(parameters []*shimast.Node) {
  for _, parameter := range parameters {
    collector.declareType(collector.scope, parameter.Name(), parameter)
  }
}

// walkConditionalType gives the names that `infer` declares a scope of their own.
// Only the true branch reads them.
func (collector *shadowCollector) walkConditionalType(node *shimast.Node) {
  conditional := node.AsConditionalTypeNode()
  outer := collector.open(node, false)
  inferred := collector.scope
  collector.scope = outer
  for _, part := range []*shimast.Node{conditional.CheckType, conditional.ExtendsType, conditional.FalseType} {
    collector.opened[part] = outer
    collector.walk(part)
  }
  collector.scope = inferred
  collector.walk(conditional.TrueType)
  collector.scope = outer
}

// scopeOfInfer returns the scope of the conditional type for which an `infer`
// declares its name, or nil when it stands outside of an `extends` type.
func (collector *shadowCollector) scopeOfInfer(node *shimast.Node) *shadowScope {
  for ; node.Parent != nil; node = node.Parent {
    if node.Parent.Kind == shimast.KindConditionalType && node.Parent.AsConditionalTypeNode().ExtendsType == node {
      return collector.opened[node.Parent]
    }
  }
  return nil
}

// ownTypeParameters returns the type parameters of a node that opens a scope for
// nothing else.
func ownTypeParameters(node *shimast.Node) []*shimast.Node {
  switch node.Kind {
  case shimast.KindClassDeclaration, shimast.KindClassExpression, shimast.KindInterfaceDeclaration, shimast.KindTypeAliasDeclaration,
    shimast.KindMethodSignature, shimast.KindCallSignature, shimast.KindConstructSignature,
    shimast.KindFunctionType, shimast.KindConstructorType:
    return node.TypeParameters()
  case shimast.KindMappedType:
    return []*shimast.Node{node.AsMappedTypeNode().TypeParameter}
  }
  return nil
}

func (collector *shadowCollector) declareList(node *shimast.Node) {
  list := node.AsVariableDeclarationList()
  if list == nil || list.Declarations == nil {
    return
  }
  scope := collector.scope
  if shimast.IsVar(node) {
    for !scope.hoists {
      scope = scope.parent
    }
  }
  for _, declaration := range list.Declarations.Nodes {
    for _, name := range bindingIdentifierNodes(declaration.Name()) {
      collector.declare(scope, name, declaration)
    }
  }
}

func (collector *shadowCollector) walk(node *shimast.Node) {
  if node == nil || isJSDocGraft(node) {
    return
  }
  if isFunctionLikeKind(node) {
    if node.Kind == shimast.KindFunctionDeclaration {
      collector.declare(collector.scope, node.Name(), node)
    }
    outer := collector.scope
    if node.Body() == nil {
      // The parameters name nothing here, but their types may.
      if parameters := node.TypeParameters(); len(parameters) != 0 {
        collector.open(node, true)
        collector.declareTypes(parameters)
      }
      node.ForEachChild(collector.visitChild)
      collector.scope = outer
      return
    }
    if node.Kind == shimast.KindFunctionExpression && node.Name() != nil {
      collector.open(node, false)
      collector.declare(collector.scope, node.Name(), node)
    }
    collector.open(node, true)
    collector.scope.body = node.Body()
    for _, parameter := range node.Parameters() {
      collector.declarePattern(parameter.Name(), parameter)
    }
    collector.declareTypes(node.TypeParameters())
    node.ForEachChild(collector.visitChild)
    collector.scope = outer
    return
  }
  switch node.Kind {
  case shimast.KindDecorator, shimast.KindComputedPropertyName:
    if outer := collector.scopeOfHead(node); outer != nil {
      inner := collector.scope
      collector.scope, collector.opened[node] = outer, outer
      node.ForEachChild(collector.visitChild)
      collector.scope = inner
      return
    }
  case shimast.KindVariableDeclarationList:
    collector.declareList(node)
  case shimast.KindClassDeclaration:
    collector.declare(collector.scope, node.Name(), node)
  case shimast.KindEnumDeclaration:
    collector.declare(collector.scope, node.Name(), node)
    outer := collector.open(node, false)
    for _, member := range node.AsEnumDeclaration().Members.Nodes {
      collector.declare(collector.scope, member.Name(), member)
    }
    node.ForEachChild(collector.visitChild)
    collector.scope = outer
    return
  case shimast.KindTypeAliasDeclaration, shimast.KindInterfaceDeclaration:
    collector.declareType(collector.scope, node.Name(), node)
  case shimast.KindConditionalType:
    collector.walkConditionalType(node)
    return
  case shimast.KindInferType:
    if scope := collector.scopeOfInfer(node); scope != nil {
      parameter := node.AsInferTypeNode().TypeParameter
      collector.declareType(scope, parameter.Name(), parameter)
    }
  case shimast.KindClassExpression:
    if node.Name() != nil {
      outer := collector.open(node, false)
      collector.declare(collector.scope, node.Name(), node)
      collector.declareTypes(node.TypeParameters())
      node.ForEachChild(collector.visitChild)
      collector.scope = outer
      return
    }
  case shimast.KindImportDeclaration:
    collector.declareImports(node.AsImportDeclaration().ImportClause)
    return
  case shimast.KindImportEqualsDeclaration:
    collector.declareImport(node.Name(), node, node.AsImportEqualsDeclaration().IsTypeOnly)
    return
  case shimast.KindModuleDeclaration:
    if node.ModifierFlags()&shimast.ModifierFlagsAmbient != 0 {
      return
    }
    // The B of `namespace A.B {}` is a member of A.
    if node.Parent.Kind != shimast.KindModuleDeclaration {
      collector.declare(collector.scope, node.Name(), node)
    }
  case shimast.KindModuleBlock, shimast.KindClassStaticBlockDeclaration:
    collector.inside(node, true)
    return
  case shimast.KindBlock:
    // The body of a function or a static block is the scope opened for it.
    if parent := node.Parent; parent == nil ||
      (!isFunctionLikeKind(parent) && parent.Kind != shimast.KindClassStaticBlockDeclaration) {
      collector.inside(node, false)
      return
    }
  case shimast.KindCaseBlock,
    shimast.KindForStatement,
    shimast.KindForInStatement,
    shimast.KindForOfStatement:
    collector.inside(node, false)
    return
  case shimast.KindCatchClause:
    outer := collector.open(node, false)
    if declaration := node.AsCatchClause().VariableDeclaration; declaration != nil {
      collector.declarePattern(declaration.Name(), declaration)
    }
    node.ForEachChild(collector.visitChild)
    collector.scope = outer
    return
  }
  if parameters := ownTypeParameters(node); len(parameters) != 0 {
    outer := collector.open(node, false)
    collector.declareTypes(parameters)
    node.ForEachChild(collector.visitChild)
    collector.scope = outer
    return
  }
  node.ForEachChild(collector.visitChild)
}

// declareImports binds the names an import clause brings in.
func (collector *shadowCollector) declareImports(node *shimast.Node) {
  if node == nil {
    return
  }
  clause, isType := node.AsImportClause(), node.IsTypeOnly()
  collector.declareImport(clause.Name(), node, isType)
  if clause.NamedBindings == nil {
    return
  }
  switch clause.NamedBindings.Kind {
  case shimast.KindNamespaceImport:
    collector.declareImport(clause.NamedBindings.Name(), clause.NamedBindings, isType)
  case shimast.KindNamedImports:
    if elements := clause.NamedBindings.AsNamedImports().Elements; elements != nil {
      for _, element := range elements.Nodes {
        collector.declareImport(element.Name(), element, isType || element.AsImportSpecifier().IsTypeOnly)
      }
    }
  }
}

// declareImport binds an imported name in the current scope.
func (collector *shadowCollector) declareImport(name, declaration *shimast.Node, isType bool) {
  if isType {
    collector.declareType(collector.scope, name, declaration)
  } else {
    collector.declare(collector.scope, name, declaration)
  }
}

// preferConstLexicalScope returns the node whose scope holds node, by its
// ancestors alone: a function for its body and its parameters. A property of a
// class counts as one.
func preferConstLexicalScope(node *shimast.Node) *shimast.Node {
  if node == nil {
    return nil
  }
  for ancestor := node.Parent; ancestor != nil; ancestor = ancestor.Parent {
    if isFunctionLikeKind(ancestor) {
      return ancestor
    }
    switch ancestor.Kind {
    case shimast.KindSourceFile,
      shimast.KindModuleBlock,
      shimast.KindCaseBlock,
      shimast.KindForStatement,
      shimast.KindForInStatement,
      shimast.KindForOfStatement,
      shimast.KindCatchClause,
      shimast.KindClassStaticBlockDeclaration,
      shimast.KindPropertyDeclaration:
      return ancestor
    case shimast.KindBlock:
      if ancestor.Parent != nil && (isFunctionLikeKind(ancestor.Parent) ||
        ancestor.Parent.Kind == shimast.KindClassStaticBlockDeclaration) {
        return ancestor.Parent
      }
      return ancestor
    }
  }
  return nil
}

// scopeShadowsGlobalType reports whether a scope around the type reference
// `node` binds `name` itself: a type parameter, a class expression's own name,
// or a statement of an enclosing block, namespace or file.
// It classifies syntax, not the referenced type's resolved symbol, and runs
// only for a reference that spells one of the few global names.
func scopeShadowsGlobalType(node *shimast.Node, name string) bool {
  return typeBoundWithin(node, nil, name)
}

// typeBoundWithin is scopeShadowsGlobalType for the scopes inside outer alone.
// Without an outer node the climb ends with the file.
func typeBoundWithin(node, outer *shimast.Node, name string) bool {
  child := node
  for scope := node.Parent; scope != nil && scope != outer; child, scope = scope, scope.Parent {
    var parameters *shimast.NodeList
    switch scope.Kind {
    case shimast.KindDecorator, shimast.KindComputedPropertyName:
      scope = ownerOfHead(scope)
    case shimast.KindConditionalType:
      // Only the true branch sees what the `extends` type infers.
      conditional := scope.AsConditionalTypeNode()
      if child == conditional.TrueType && typeInfersName(conditional.ExtendsType, name) {
        return true
      }
    case shimast.KindSourceFile,
      shimast.KindBlock,
      shimast.KindModuleBlock:
      if statementsBindName(scope.Statements(), name) {
        return true
      }
    case shimast.KindCaseBlock:
      if block := scope.AsCaseBlock(); block.Clauses != nil {
        for _, clause := range block.Clauses.Nodes {
          if statementsBindName(clause.Statements(), name) {
            return true
          }
        }
      }
    case shimast.KindClassExpression:
      if identifierText(scope.Name()) == name {
        return true
      }
      parameters = scope.TypeParameterList()
    case shimast.KindClassDeclaration,
      shimast.KindInterfaceDeclaration,
      shimast.KindTypeAliasDeclaration:
      parameters = scope.TypeParameterList()
    case shimast.KindMappedType:
      if parameter := scope.AsMappedTypeNode().TypeParameter; parameter != nil &&
        identifierText(parameter.Name()) == name {
        return true
      }
    default:
      if function := scope.FunctionLikeData(); function != nil {
        parameters = function.TypeParameters
      }
    }
    if parameters != nil {
      for _, parameter := range parameters.Nodes {
        if identifierText(parameter.Name()) == name {
          return true
        }
      }
    }
  }
  return false
}

// typeInfersName reports whether an `extends` type holds `infer name` for its
// own conditional type. The `extends` type of a nested one keeps its names.
func typeInfersName(node *shimast.Node, name string) bool {
  if node.Kind == shimast.KindInferType &&
    identifierText(node.AsInferTypeNode().TypeParameter.Name()) == name {
    return true
  }
  return node.ForEachChild(func(child *shimast.Node) bool {
    if node.Kind == shimast.KindConditionalType && child == node.AsConditionalTypeNode().ExtendsType {
      return false
    }
    return typeInfersName(child, name)
  })
}

// statementsBindName reports whether one of the statements declares `name` in
// their shared scope.
//
// The guard is intentionally comprehensive: it returns true when the
// name is bound by ANY declaration, because over-bailing
// (declining to rewrite a real global type because a same-named binding
// exists) suppresses the finding of a rule as well as its fix. A same-named
// value binding need not create a type, and an import's type meaning is not
// resolved here. The conservative guard recognizes bindings from:
//   - a `type` / `interface` / `class` / `enum` declaration,
//   - a `function` declaration,
//   - a `namespace` / `module` declaration,
//   - a `let` / `const` / `var` value declaration,
//   - an import binding (default, namespace, or named — including an
//     aliased `{ X as String }`, where the LOCAL name is what binds), or
//   - an `import X = require(...)` / `import X = A.B` binding.
func statementsBindName(statements []*shimast.Node, name string) bool {
  bindsName := func(node *shimast.Node) bool { return identifierText(node) == name }
  return slices.ContainsFunc(statements, func(statement *shimast.Node) bool {
    switch statement.Kind {
    case shimast.KindTypeAliasDeclaration, shimast.KindInterfaceDeclaration, shimast.KindClassDeclaration,
      shimast.KindEnumDeclaration, shimast.KindFunctionDeclaration, shimast.KindModuleDeclaration,
      shimast.KindImportEqualsDeclaration:
      return bindsName(statement.Name())
    case shimast.KindVariableStatement:
      list := statement.AsVariableStatement().DeclarationList.AsVariableDeclarationList()
      return slices.ContainsFunc(list.Declarations.Nodes, func(declaration *shimast.Node) bool {
        return slices.ContainsFunc(bindingIdentifierNodes(declaration.Name()), bindsName)
      })
    case shimast.KindImportDeclaration:
      return importDeclarationBindsName(statement, name)
    }
    return false
  })
}

// importDeclarationBindsName reports whether a top-level import statement
// introduces `name` as a local binding: a default import, a namespace
// import, or a named import (using the LOCAL name, so `{ X as String }`
// binds `String`).
func importDeclarationBindsName(stmt *shimast.Node, name string) bool {
  clauseNode := stmt.AsImportDeclaration().ImportClause
  if clauseNode == nil {
    return false
  }
  if identifierText(clauseNode.Name()) == name {
    return true
  }
  bindings := clauseNode.AsImportClause().NamedBindings
  if bindings == nil {
    return false
  }
  if bindings.Kind == shimast.KindNamespaceImport {
    return identifierText(bindings.Name()) == name
  }
  return slices.ContainsFunc(bindings.AsNamedImports().Elements.Nodes, func(specifier *shimast.Node) bool {
    return identifierText(specifier.Name()) == name
  })
}
