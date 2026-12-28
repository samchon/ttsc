// The lexical scopes of a file: which declaration a name reads where it stands,
// which places write to that declaration, and which functions capture it.
//
// One walk collects the scopes with their bindings, and the rules of a file share
// the collection. It reads syntax only. The parameters of a signature without a
// body bind nothing here.
package linthost

import (
  "slices"
  "sync"
  "sync/atomic"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// lexicalScope is one lexical scope. hoists marks the ones that take in the
// `var` declarations of the blocks below them. names holds the values, and types
// the names that no value has: of a type alias, an interface, a type parameter
// (also one of `infer`) and a type-only import. Most scopes declare nothing, and
// both maps are nil in them. The scope of a function has the body of that function.
type lexicalScope struct {
  parent *lexicalScope
  names  map[string]*lexicalBinding
  types  map[string]*lexicalBinding
  body   *shimast.Node
  hoists bool
}

// declared returns the declaration of name in the scope. A value comes before a
// type of that name, and a type before a namespace, which only adds to it.
func (scope *lexicalScope) declared(name string) *lexicalBinding {
  value, kind := scope.names[name], scope.types[name]
  if value == nil || kind != nil && value.declaration.Kind == shimast.KindModuleDeclaration {
    return kind
  }
  return value
}

// lexicalBinding is the first declaration of a name in its scope, as a value or as
// a type. text is the name as the code reads it, which the quotes around the name
// of an enum member are no part of.
type lexicalBinding struct {
  text        string
  name        *shimast.Node
  declaration *shimast.Node
  scope       *lexicalScope
  meaning     nameMeaning
  isType      bool
}

type lexicalScopes struct {
  scope *lexicalScope
  // bindings holds the values and the types of the file, without those of ambient
  // bodies, which describe code of another place.
  bindings []*lexicalBinding
  // ambient tells that the walk is inside an ambient body.
  ambient    bool
  visitChild func(*shimast.Node) bool
  // opened holds the innermost scope each node opens. A part that does not see
  // the names of the node it belongs to has the scope around that node: a
  // decorator, a computed name, and all of a conditional type but the true branch.
  opened map[*shimast.Node]*lexicalScope
}

type lexicalScopesKey struct{}

type sharedFileScopes struct {
  once   sync.Once
  scopes *lexicalScopes
}

func (s *sharedFileScopes) get(file *shimast.SourceFile) *lexicalScopes {
  s.once.Do(func() { s.scopes = collectLexicalScopes(file.AsNode()) })
  return s.scopes
}

// lexicalScopesOf returns the scopes of the file that holds node. The rules of a
// file share one collection, so none may change it.
func lexicalScopesOf(ctx *Context, node *shimast.Node) *lexicalScopes {
  if cached, ok := ctx.fileValue(lexicalScopesKey{}); ok {
    return cached.(*lexicalScopes)
  }
  var collector *lexicalScopes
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

// lexicalScopesCollectCount counts the collections. A test requires one for each
// file, whatever the number of names its rules look up.
var lexicalScopesCollectCount atomic.Int64

func collectLexicalScopes(file *shimast.Node) *lexicalScopes {
  lexicalScopesCollectCount.Add(1)
  collector := &lexicalScopes{opened: map[*shimast.Node]*lexicalScope{}}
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
func (collector *lexicalScopes) bindingOf(identifier *shimast.Node) *lexicalBinding {
  return collector.bindingNamed(identifier, identifierText(identifier))
}

// bindingNamed returns the declaration that name would read as a value where node
// stands. It passes over a type-only import and a namespace of types alone.
func (collector *lexicalScopes) bindingNamed(node *shimast.Node, name string) *lexicalBinding {
  for scope := collector.scopeAround(node); scope != nil; scope = scope.parent {
    if binding := scope.names[name]; binding != nil && binding.meaning&valueMeaning != 0 && binding.reaches(node) {
      return binding
    }
  }
  return nil
}

// bindingMeaning returns the declaration that name stands for, in one of the
// meanings asked, where node stands, or nil when the scopes hold none. It passes
// over a declaration of the name that lacks the meaning, and over one of the kind
// passed.
func (collector *lexicalScopes) bindingMeaning(node *shimast.Node, name string, asked nameMeaning, passed shimast.Kind) *lexicalBinding {
  for scope := collector.scopeAround(node); scope != nil; scope = scope.parent {
    for _, binding := range [...]*lexicalBinding{scope.names[name], scope.types[name]} {
      if binding != nil && binding.declaration.Kind != passed && binding.meaning&asked != 0 && binding.reaches(node) {
        return binding
      }
    }
  }
  return nil
}

// bindingMeantBy returns the declaration that the identifier stands for as a
// value, a type or a namespace, or nil when the scopes hold none. It passes over
// `import a = b.c`, whose meaning lies in b: a use of that name is taken for one
// of the declaration around it.
func (collector *lexicalScopes) bindingMeantBy(identifier *shimast.Node) *lexicalBinding {
  return collector.bindingMeaning(identifier, identifierText(identifier), meaningAskedBy(identifier), shimast.KindImportEqualsDeclaration)
}

// typeOf returns the declaration of the type that the identifier names, or nil
// when the file declares none. A value of that name is not what a type refers to.
func (collector *lexicalScopes) typeOf(identifier *shimast.Node) *lexicalBinding {
  return collector.bindingMeaning(identifier, identifierText(identifier), typeMeaning, shimast.KindUnknown)
}

// reaches reports whether node, which stands in the scope of the binding, can
// read it. The parameters and the return type of a function know no name that
// its body declares.
func (binding *lexicalBinding) reaches(node *shimast.Node) bool {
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

// meaningOf returns what the name of a declaration stands for. An import has every
// meaning, since only its module could tell.
func meaningOf(declaration *shimast.Node) nameMeaning {
  switch declaration.Kind {
  case shimast.KindImportClause, shimast.KindNamespaceImport, shimast.KindImportSpecifier,
    shimast.KindImportEqualsDeclaration, shimast.KindEnumDeclaration:
    return anyMeaning
  case shimast.KindClassDeclaration, shimast.KindClassExpression:
    return valueMeaning | typeMeaning
  case shimast.KindModuleDeclaration:
    if namespaceHoldsCode(declaration) {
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
func (collector *lexicalScopes) scopeAround(node *shimast.Node) *lexicalScope {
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
func (collector *lexicalScopes) scopeOfHead(node *shimast.Node) *lexicalScope {
  owner := ownerOfHead(node)
  if collector.opened[owner] == nil {
    return nil
  }
  return collector.scopeAround(owner)
}

type bindingWritesKey struct{}

// writesTo returns the identifiers by which the file writes to binding after its
// declaration. The first question collects the writes to every binding.
func writesTo(ctx *Context, binding *lexicalBinding) []*shimast.Node {
  if cached, ok := ctx.fileValue(bindingWritesKey{}); ok {
    return cached.(map[*lexicalBinding][]*shimast.Node)[binding]
  }
  scopes := lexicalScopesOf(ctx, binding.name)
  writes := map[*lexicalBinding][]*shimast.Node{}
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
  binding   *lexicalBinding
}

// capturedReads returns what fn, with the functions inside it, takes from the
// functions around it: the first read of each binding, in source order. Globals,
// imports and other bindings of the module are not captured: no call gives them
// a new value.
func capturedReads(ctx *Context, fn *shimast.Node) []capturedRead {
  seen := map[*lexicalBinding]bool{}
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
func variableReadsOf(ctx *Context) map[*lexicalBinding][]*shimast.Node {
  if cached, ok := ctx.fileValue(variableReadsKey{}); ok {
    return cached.(map[*lexicalBinding][]*shimast.Node)
  }
  variableReadsCollectCount.Add(1)
  reads := map[*lexicalBinding][]*shimast.Node{}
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
func (collector *lexicalScopes) open(node *shimast.Node, hoists bool) *lexicalScope {
  outer := collector.scope
  collector.scope = &lexicalScope{parent: outer, hoists: hoists}
  collector.opened[node] = collector.scope
  return outer
}

// inside collects the children of node in a new scope of node.
func (collector *lexicalScopes) inside(node *shimast.Node, hoists bool) {
  outer := collector.open(node, hoists)
  node.ForEachChild(collector.visitChild)
  collector.scope = outer
}

// declarePattern declares every name of a binding name in the current scope.
func (collector *lexicalScopes) declarePattern(pattern, declaration *shimast.Node) {
  for _, name := range bindingIdentifierNodes(pattern) {
    collector.declare(collector.scope, name, declaration)
  }
}

// declare records the first declaration of a name in scope.
func (collector *lexicalScopes) declare(scope *lexicalScope, name, declaration *shimast.Node) {
  collector.declareAs(scope, identifierText(name), name, declaration)
}

// declareAs records the first declaration in scope of the name that text spells.
// A namespace merges into a class, function or enum of its name, so it gives way
// to them.
func (collector *lexicalScopes) declareAs(scope *lexicalScope, text string, name, declaration *shimast.Node) {
  if text == "" || text == "this" {
    return
  }
  binding := &lexicalBinding{text: text, name: name, declaration: declaration, scope: scope, meaning: meaningOf(declaration)}
  if first := scope.names[text]; first != nil {
    // One of several namespaces of a name may hold the code, and one that merges
    // into a class or function gives it the meaning of a namespace.
    if declaration.Kind == shimast.KindModuleDeclaration {
      first.meaning |= binding.meaning
      return
    }
    if first.declaration.Kind != shimast.KindModuleDeclaration {
      return
    }
    binding.meaning |= first.meaning
  }
  if scope.names == nil {
    scope.names = map[string]*lexicalBinding{}
  }
  scope.names[text] = binding
  collector.record(binding)
}

// record adds a binding to those of the file.
func (collector *lexicalScopes) record(binding *lexicalBinding) {
  if !collector.ambient {
    collector.bindings = append(collector.bindings, binding)
  }
}

// declareType records the first declaration in scope of a name that is no value.
func (collector *lexicalScopes) declareType(scope *lexicalScope, name, declaration *shimast.Node) {
  text := identifierText(name)
  if text == "" || scope.types[text] != nil {
    return
  }
  if scope.types == nil {
    scope.types = map[string]*lexicalBinding{}
  }
  binding := &lexicalBinding{text: text, name: name, declaration: declaration, scope: scope, meaning: meaningOf(declaration), isType: true}
  scope.types[text] = binding
  collector.record(binding)
}

// declareTypes records type parameters in the current scope.
func (collector *lexicalScopes) declareTypes(parameters []*shimast.Node) {
  for _, parameter := range parameters {
    collector.declareType(collector.scope, parameter.Name(), parameter)
  }
}

// walkConditionalType gives the names that `infer` declares a scope of their own.
// Only the true branch reads them.
func (collector *lexicalScopes) walkConditionalType(node *shimast.Node) {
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
func (collector *lexicalScopes) scopeOfInfer(node *shimast.Node) *lexicalScope {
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

func (collector *lexicalScopes) declareList(node *shimast.Node) {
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

func (collector *lexicalScopes) walk(node *shimast.Node) {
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
      // The initializers read `"a"` as `a` too.
      text, _ := staticPropertyName(member.Name())
      collector.declareAs(collector.scope, text, member.Name(), member)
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
    // The B of `namespace A.B {}` is a member of A, and `global` is no name.
    if node.Parent.Kind != shimast.KindModuleDeclaration && node.AsModuleDeclaration().Keyword != shimast.KindGlobalKeyword {
      collector.declare(collector.scope, node.Name(), node)
    }
    outer := collector.ambient
    collector.ambient = outer || node.ModifierFlags()&shimast.ModifierFlagsAmbient != 0
    node.ForEachChild(collector.visitChild)
    collector.ambient = outer
    return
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
func (collector *lexicalScopes) declareImports(node *shimast.Node) {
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
func (collector *lexicalScopes) declareImport(name, declaration *shimast.Node, isType bool) {
  if isType {
    collector.declareType(collector.scope, name, declaration)
  } else {
    collector.declare(collector.scope, name, declaration)
  }
}

// scopeHolder returns the node whose scope holds node, by its ancestors alone: a
// function for its body and its parameters. A property of a class counts as one.
func scopeHolder(node *shimast.Node) *shimast.Node {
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
