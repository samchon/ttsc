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
  "sort"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type noShadow struct{}

func (noShadow) Name() string           { return "no-shadow" }
func (noShadow) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindSourceFile} }
func (noShadow) Check(ctx *Context, node *shimast.Node) {
  if node == nil {
    return
  }
  collector := lexicalScopesOf(ctx, node)
  sort.SliceStable(collector.bindings, func(left, right int) bool {
    return collector.bindings[left].name.Pos() < collector.bindings[right].name.Pos()
  })
  for _, binding := range collector.bindings {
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
// `var` declarations of the blocks below them.
type shadowScope struct {
  parent *shadowScope
  names  map[string]*shadowBinding
  hoists bool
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

// lexicalScopesOf returns the scopes of the file that holds node. The rules that
// ask for them during one walk of a file share one collection.
func lexicalScopesOf(ctx *Context, node *shimast.Node) *shadowCollector {
  if cached, ok := ctx.fileValue(lexicalScopesKey{}); ok {
    return cached.(*shadowCollector)
  }
  for node.Parent != nil {
    node = node.Parent
  }
  collector := &shadowCollector{opened: map[*shimast.Node]*shadowScope{}}
  collector.visitChild = func(child *shimast.Node) bool {
    collector.walk(child)
    return false
  }
  collector.within(node, true, func() { node.ForEachChild(collector.visitChild) })
  ctx.setFileValue(lexicalScopesKey{}, collector)
  return collector
}

// bindingOf returns the declaration the identifier reads, or nil when no code
// of the file declares it.
func (collector *shadowCollector) bindingOf(identifier *shimast.Node) *shadowBinding {
  return collector.bindingNamed(identifier, identifierText(identifier))
}

// bindingNamed returns the declaration that name would read where node stands.
func (collector *shadowCollector) bindingNamed(node *shimast.Node, name string) *shadowBinding {
  for node = node.Parent; node != nil; node = node.Parent {
    scope := collector.opened[node]
    if scope == nil {
      continue
    }
    for ; scope != nil; scope = scope.parent {
      if binding := scope.names[name]; binding != nil {
        return binding
      }
    }
    return nil
  }
  return nil
}

// writesTo returns the identifiers by which the file writes to binding after its
// declaration.
func writesTo(ctx *Context, binding *shadowBinding) []*shimast.Node {
  scopes := lexicalScopesOf(ctx, binding.name)
  name := identifierText(binding.name)
  var writes []*shimast.Node
  forEachFileNodeOf(ctx, writeKinds, func(node *shimast.Node) {
    for _, target := range writeTargetIdentifiers(node) {
      if identifierText(target) == name && scopes.bindingOf(target) == binding {
        writes = append(writes, target)
      }
    }
  })
  return writes
}

// capturedRead is the first read in a function of a binding that a function
// around it declares.
type capturedRead struct {
  reference *shimast.Node
  binding   *shadowBinding
}

// capturedReads returns what fn, with the functions inside it, takes from the
// functions around it, in source order. Globals, imports and other bindings of
// the module are not captured: no call gives them a new value.
func capturedReads(ctx *Context, fn *shimast.Node) []capturedRead {
  scopes := lexicalScopesOf(ctx, fn)
  seen := map[*shadowBinding]bool{}
  var reads []capturedRead
  walkDescendants(fn, func(node *shimast.Node) {
    if !isValueReference(node) {
      return
    }
    binding := scopes.bindingOf(node)
    if binding == nil || seen[binding] {
      return
    }
    seen[binding] = true
    if !nodeHolds(fn, binding.declaration) && nearestFunction(binding.declaration) != nil {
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

// within runs visit in a new scope that node opens below the current one.
func (collector *shadowCollector) within(node *shimast.Node, hoists bool, visit func()) {
  outer := collector.scope
  collector.scope = &shadowScope{parent: outer, names: map[string]*shadowBinding{}, hoists: hoists}
  collector.opened[node] = collector.scope
  visit()
  collector.scope = outer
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
  children := func() { node.ForEachChild(collector.visitChild) }
  if isFunctionLikeKind(node) {
    if node.Kind == shimast.KindFunctionDeclaration {
      collector.declare(collector.scope, node.Name(), node)
    }
    if node.Body() == nil {
      return
    }
    inside := func() {
      collector.within(node, true, func() {
        for _, parameter := range node.Parameters() {
          for _, name := range bindingIdentifierNodes(parameter.Name()) {
            collector.declare(collector.scope, name, parameter)
          }
        }
        children()
      })
    }
    if node.Kind == shimast.KindFunctionExpression && node.Name() != nil {
      collector.within(node, false, func() {
        collector.declare(collector.scope, node.Name(), node)
        inside()
      })
      return
    }
    inside()
    return
  }
  switch node.Kind {
  case shimast.KindVariableDeclarationList:
    collector.declareList(node)
  case shimast.KindClassDeclaration, shimast.KindEnumDeclaration:
    collector.declare(collector.scope, node.Name(), node)
  case shimast.KindClassExpression:
    if node.Name() != nil {
      collector.within(node, false, func() {
        collector.declare(collector.scope, node.Name(), node)
        children()
      })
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
    collector.within(node, true, children)
    return
  case shimast.KindBlock:
    // The body of a function or a static block is the scope opened for it.
    if parent := node.Parent; parent == nil ||
      (!isFunctionLikeKind(parent) && parent.Kind != shimast.KindClassStaticBlockDeclaration) {
      collector.within(node, false, children)
      return
    }
  case shimast.KindCaseBlock,
    shimast.KindForStatement,
    shimast.KindForInStatement,
    shimast.KindForOfStatement:
    collector.within(node, false, children)
    return
  case shimast.KindCatchClause:
    collector.within(node, false, func() {
      if declaration := node.AsCatchClause().VariableDeclaration; declaration != nil {
        for _, name := range bindingIdentifierNodes(declaration.Name()) {
          collector.declare(collector.scope, name, declaration)
        }
      }
      children()
    })
    return
  }
  children()
}

// declareImports binds the names an import clause brings in as values.
func (collector *shadowCollector) declareImports(node *shimast.Node) {
  if node == nil || node.IsTypeOnly() {
    return
  }
  clause := node.AsImportClause()
  collector.declare(collector.scope, clause.Name(), node)
  if clause.NamedBindings == nil {
    return
  }
  switch clause.NamedBindings.Kind {
  case shimast.KindNamespaceImport:
    collector.declare(collector.scope, clause.NamedBindings.Name(), clause.NamedBindings)
  case shimast.KindNamedImports:
    if elements := clause.NamedBindings.AsNamedImports().Elements; elements != nil {
      for _, element := range elements.Nodes {
        if !element.AsImportSpecifier().IsTypeOnly {
          collector.declare(collector.scope, element.Name(), element)
        }
      }
    }
  }
}

func init() {
  Register(noShadow{})
}
