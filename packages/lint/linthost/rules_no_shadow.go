// noShadow reports a binding whose name matches a binding of a scope around it.
// The inner declaration silently obscures the outer one: readers expect `outer`
// inside the body to mean the outer binding, but it now resolves to the inner
// one. The pattern is almost always an accidental rebind during refactoring.
// https://eslint.org/docs/latest/rules/no-shadow
//
// One walk collects the scopes of the file with their bindings, then each
// binding is compared with the scopes around its own. Both steps read syntax
// only. As in ESLint's default, an outer variable declared after the inner one
// is not hidden by it, while an outer function is, because it is hoisted.
//
// Type parameters, type-only imports, ambient bodies and the parameters of a
// signature without a body bind nothing here. The scopes hold the name of a
// namespace for other rules, while this rule passes over it.
package linthost

import (
  "cmp"
  "slices"
  "sync"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type noShadow struct{}

func (noShadow) Name() string           { return "no-shadow" }
func (noShadow) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindSourceFile} }
func (noShadow) Check(ctx *Context, node *shimast.Node) {
  if node == nil {
    return
  }
  // Both walks of the file read the collection, so the order is made in a copy.
  bindings := slices.Clone(lexicalScopesOf(ctx, node).bindings)
  slices.SortStableFunc(bindings, func(left, right *shadowBinding) int {
    return cmp.Compare(left.name.Pos(), right.name.Pos())
  })
  for _, binding := range bindings {
    if binding.declaration.Kind == shimast.KindModuleDeclaration {
      continue
    }
    name := identifierText(binding.name)
    for scope := binding.scope.parent; scope != nil; scope = scope.parent {
      outer := scope.names[name]
      if outer == nil || outer.declaration.Kind == shimast.KindModuleDeclaration {
        continue
      }
      if !binding.namesInitializerOf(outer) && !binding.precedes(outer) {
        ctx.Report(binding.name, "'"+name+"' is already declared in the upper scope.")
      }
      break
    }
  }
}

// shadowScope is one lexical scope. hoists marks the ones that take in the
// `var` declarations of the blocks below them. typeImports holds the names that
// a type-only import binds, which no value has. Most scopes declare nothing, and
// both maps are nil in them.
type shadowScope struct {
  parent      *shadowScope
  names       map[string]*shadowBinding
  typeImports map[string]*shadowBinding
  hoists      bool
}

// shadowBinding is the first declaration of a name in its scope.
type shadowBinding struct {
  name        *shimast.Node
  declaration *shimast.Node
  scope       *shadowScope
}

// namesInitializerOf reports whether the binding is the own name of a function
// or class expression in the initializer of outer: `const a = function a() {}`.
func (binding *shadowBinding) namesInitializerOf(outer *shadowBinding) bool {
  switch binding.declaration.Kind {
  case shimast.KindFunctionExpression, shimast.KindClassExpression:
    return outer.declaration.Kind == shimast.KindVariableDeclaration &&
      outer.declaration.Pos() <= binding.name.Pos() && binding.name.End() <= outer.declaration.End()
  }
  return false
}

// precedes reports whether outer is declared later and does not exist yet where
// the binding stands.
func (binding *shadowBinding) precedes(outer *shadowBinding) bool {
  return binding.name.End() <= outer.name.Pos() && outer.declaration.Kind != shimast.KindFunctionDeclaration
}

type shadowCollector struct {
  scope      *shadowScope
  bindings   []*shadowBinding
  visitChild func(*shimast.Node) bool
  // opened holds the innermost scope each node opens.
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
    if binding := scope.names[name]; binding != nil {
      return binding
    }
  }
  return nil
}

// bindingOrTypeImportOf returns the nearest declaration of the identifier's
// name, also when that is a type-only import.
func (collector *shadowCollector) bindingOrTypeImportOf(identifier *shimast.Node) *shadowBinding {
  name := identifierText(identifier)
  for scope := collector.scopeAround(identifier); scope != nil; scope = scope.parent {
    if binding := scope.names[name]; binding != nil {
      return binding
    }
    if binding := scope.typeImports[name]; binding != nil {
      return binding
    }
  }
  return nil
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

// nodeHolds reports whether inner is node or lies inside it.
func nodeHolds(node, inner *shimast.Node) bool {
  return node.Pos() <= inner.Pos() && inner.End() <= node.End()
}

// isValueReference reports whether node is an identifier that stands for the
// value of a binding, as opposed to a member, key, label, type or declared name.
func isValueReference(node *shimast.Node) bool {
  if node == nil || node.Kind != shimast.KindIdentifier || node.Parent == nil {
    return false
  }
  switch parent := node.Parent; parent.Kind {
  case shimast.KindShorthandPropertyAssignment, shimast.KindExportAssignment:
    return true
  case shimast.KindPropertyAccessExpression:
    return parent.Expression() == node
  case shimast.KindTypeQuery, shimast.KindMetaProperty, shimast.KindFunctionExpression, shimast.KindClassExpression:
    return false
  case shimast.KindJsxOpeningElement, shimast.KindJsxSelfClosingElement, shimast.KindJsxClosingElement:
    // A lowercase tag names an element of the host, not a binding.
    name := identifierText(node)
    return name != "" && (name[0] < 'a' || name[0] > 'z')
  }
  return shimast.IsExpressionNode(node)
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
    if node.Body() == nil {
      return
    }
    outer := collector.scope
    if node.Kind == shimast.KindFunctionExpression && node.Name() != nil {
      collector.open(node, false)
      collector.declare(collector.scope, node.Name(), node)
    }
    collector.open(node, true)
    for _, parameter := range node.Parameters() {
      collector.declarePattern(parameter.Name(), parameter)
    }
    node.ForEachChild(collector.visitChild)
    collector.scope = outer
    return
  }
  switch node.Kind {
  case shimast.KindVariableDeclarationList:
    collector.declareList(node)
  case shimast.KindClassDeclaration, shimast.KindEnumDeclaration:
    collector.declare(collector.scope, node.Name(), node)
  case shimast.KindClassExpression:
    if node.Name() != nil {
      outer := collector.open(node, false)
      collector.declare(collector.scope, node.Name(), node)
      node.ForEachChild(collector.visitChild)
      collector.scope = outer
      return
    }
  case shimast.KindImportDeclaration:
    collector.declareImports(node.AsImportDeclaration().ImportClause)
    return
  case shimast.KindImportEqualsDeclaration:
    if !node.AsImportEqualsDeclaration().IsTypeOnly {
      collector.declare(collector.scope, node.Name(), node)
    }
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

// declareImport binds an imported name in the current scope. The bindings of
// the file are its values, so a type-only import stays out of them.
func (collector *shadowCollector) declareImport(name, declaration *shimast.Node, isType bool) {
  scope := collector.scope
  if !isType {
    collector.declare(scope, name, declaration)
    return
  }
  text := identifierText(name)
  if text == "" || scope.typeImports[text] != nil {
    return
  }
  if scope.typeImports == nil {
    scope.typeImports = map[string]*shadowBinding{}
  }
  scope.typeImports[text] = &shadowBinding{name: name, declaration: declaration, scope: scope}
}

func init() {
  Register(noShadow{})
}
