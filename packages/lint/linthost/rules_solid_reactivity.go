// This file reads the reactive values of `solid/reactivity`: which names hold one,
// which function a read runs in and which arguments Solid tracks.
//
// Upstream follows every read of such a value to the scope that has to track it.
// The three checks here take their part of that model and decide nothing beyond
// it: an async function where a synchronous one is tracked, an accessor that JSX
// renders without a call, and props or a store destructured where nothing tracks
// the read.
package linthost

import (
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// solidReactiveNames holds the declared names of the values that Solid tracks. A
// pattern in place of a name is no name that anything reads.
type solidReactiveNames struct {
  ctx   *Context
  state *solidState
  // accessors give their value when they are called, as signals and memos do.
  accessors map[*shimast.Node]bool
  // objects give their values by property, as a store and merged props do.
  objects map[*shimast.Node]bool
  // setters run a function they are given where they are called.
  setters map[*shimast.Node]bool
}

func (s *solidState) reactiveNames(ctx *Context) *solidReactiveNames {
  names := &solidReactiveNames{
    ctx:       ctx,
    state:     s,
    accessors: map[*shimast.Node]bool{},
    objects:   map[*shimast.Node]bool{},
    setters:   map[*shimast.Node]bool{},
  }
  for _, variable := range s.variables {
    call := unwrapReferenceExpression(variable.Initializer())
    if call == nil || call.Kind != shimast.KindCallExpression {
      continue
    }
    name := variable.Name()
    switch s.calledExport(ctx, call) {
    case "createSignal", "createOptimistic":
      names.accessors[solidTupleName(name, 0)] = true
      names.setters[solidTupleName(name, 1)] = true
    case "useTransition":
      names.accessors[solidTupleName(name, 0)] = true
    case "createMemo", "createSelector":
      names.accessors[name] = true
    case "createStore", "createOptimisticStore":
      names.objects[solidTupleName(name, 0)] = true
      names.setters[solidTupleName(name, 1)] = true
    case "createResource":
      names.objects[solidTupleName(name, 0)] = true
    case "mergeProps", "merge", "omit", "createMutable", "createProjection":
      names.objects[name] = true
    case "splitProps":
      names.objects[name] = true
      if name.Kind == shimast.KindArrayBindingPattern {
        for index := range name.Elements() {
          names.objects[solidTupleName(name, index)] = true
        }
      }
    }
  }
  return names
}

// solidTupleName returns the name that an array pattern binds to one element as
// it is, or nil.
func solidTupleName(pattern *shimast.Node, index int) *shimast.Node {
  if pattern.Kind != shimast.KindArrayBindingPattern || index >= len(pattern.Elements()) {
    return nil
  }
  element := pattern.Elements()[index]
  if element.Kind != shimast.KindBindingElement {
    return nil
  }
  binding := element.AsBindingElement()
  if binding.DotDotDotToken != nil || binding.Initializer != nil || identifierText(binding.Name()) == "" {
    return nil
  }
  return binding.Name()
}

// reads reports whether node is a name of the set.
func (n *solidReactiveNames) reads(node *shimast.Node, set map[*shimast.Node]bool) bool {
  if identifierText(node) == "" {
    return false
  }
  binding := lexicalScopesOf(n.ctx, node).bindingOf(node)
  return binding != nil && set[binding.name]
}

// trackedArguments returns the arguments of a call that Solid runs as tracked
// functions which have to be synchronous. Solid 2 lets `createMemo`, `dynamic` and
// the function forms of a signal and a store be async.
func (n *solidReactiveNames) trackedArguments(call *shimast.Node) []*shimast.Node {
  arguments := call.Arguments()
  if len(arguments) == 0 {
    return nil
  }
  switch n.state.calledExport(n.ctx, call) {
  case "children", "createComputed", "createDeferred", "createEffect", "createErrorBoundary",
    "createLoadingBoundary", "createRenderEffect", "createRevealOrder", "createSelector",
    "createTrackedEffect", "deep", "indexArray", "isPending", "latest", "mapArray", "observable",
    "repeat", "resolve":
    return arguments[:1]
  case "createResource":
    // The first argument is a source only before a fetcher, and is one itself
    // otherwise.
    if len(arguments) > 1 && solidIsFunction(tracedValue(n.ctx, arguments[1])) {
      return arguments[:1]
    }
  case "merge", "mergeProps":
    return arguments
  case "on":
    if sources := stripParens(arguments[0]); sources.Kind == shimast.KindArrayLiteralExpression {
      return sources.Elements()
    }
    return arguments[:1]
  }
  return nil
}

// rendersUncalled reports whether a JSX container renders an accessor itself: as
// a child, or as an attribute of a DOM element. An event handler takes a function,
// and so may the prop of a component.
func (n *solidReactiveNames) rendersUncalled(container *shimast.Node) bool {
  if !n.reads(stripParens(container.Expression()), n.accessors) {
    return false
  }
  if solidIsChildExpression(container) {
    return true
  }
  attribute := container.Parent
  return attribute.Kind == shimast.KindJsxAttribute && solidAttrOnDOM(attribute) &&
    !strings.HasPrefix(solidJSXAttrName(attribute), "on")
}

// destructuresUntracked reports whether a variable destructures props or a store
// in the function that declares them, where the read happens once. In another
// function the caller decides what tracks it, and JSX tracks what it holds.
func (n *solidReactiveNames) destructuresUntracked(variable *shimast.Node) bool {
  source := stripParens(variable.Initializer())
  if variable.Name().Kind != shimast.KindObjectBindingPattern || identifierText(source) == "" {
    return false
  }
  binding := lexicalScopesOf(n.ctx, source).bindingOf(source)
  if binding == nil || !n.objects[binding.name] && !n.isProps(binding) {
    return false
  }
  scope := n.scopeOf(source)
  if scope != n.scopeOf(binding.name) {
    return false
  }
  for node := variable.Parent; node != nil && node != scope; node = node.Parent {
    if node.Kind == shimast.KindJsxExpression || node.Kind == shimast.KindJsxSpreadAttribute {
      return false
    }
  }
  return true
}

// isProps reports whether a binding is the props of a component: the only
// parameter of a function, called props, or called anything in a function that
// holds JSX and has the name of a component.
func (n *solidReactiveNames) isProps(binding *shadowBinding) bool {
  if binding.declaration.Kind != shimast.KindParameter {
    return false
  }
  parameter := binding.declaration.AsParameterDeclaration()
  fn := binding.declaration.Parent
  if parameter.Name() != binding.name || parameter.Initializer != nil || parameter.DotDotDotToken != nil ||
    len(fn.Parameters()) != 1 || n.runsInPlace(fn) {
    return false
  }
  // A render prop and a function in a tagged template are no components.
  if _, parent := outsideWrappers(fn); parent.Kind == shimast.KindJsxExpression ||
    parent.Kind == shimast.KindTemplateSpan {
    return false
  }
  name := identifierText(binding.name)
  if strings.Contains(name, "props") || strings.Contains(name, "Props") {
    return true
  }
  return solidFunctionName(fn) != "" && slices.Contains(n.state.components, fn)
}

// scopeOf returns the function whose run evaluates node, or nil for the file.
func (n *solidReactiveNames) scopeOf(node *shimast.Node) *shimast.Node {
  fn := nearestFunction(node)
  for fn != nil && n.runsInPlace(fn) {
    fn = nearestFunction(fn)
  }
  return fn
}

// runsInPlace reports whether a function runs while the one around it does, so
// that its reads count as reads of that one: a function called where it is
// written, the callback of an array method, and one that Solid calls at once.
func (n *solidReactiveNames) runsInPlace(fn *shimast.Node) bool {
  child, call := outsideWrappers(fn)
  if call == nil || call.Kind != shimast.KindCallExpression {
    return false
  }
  if call.Expression() == child {
    return true
  }
  arguments := call.Arguments()
  exported := n.state.calledExport(n.ctx, call)
  switch exported {
  case "indexArray", "mapArray", "repeat":
    return slices.Index(arguments, child) == 1
  }
  if hasModifier(fn, shimast.KindAsyncKeyword) {
    return false
  }
  callee := stripParens(call.Expression())
  switch {
  case exported == "batch" || exported == "flush" || exported == "produce":
    return len(arguments) == 1
  case readsGlobalMember(n.ctx, callee, "Array", "from"):
    return slices.Index(arguments, child) == 1
  case callee.Kind == shimast.KindPropertyAccessExpression:
    return len(arguments) == 1 && solidArrayMethods[identifierText(callee.Name())] &&
      stripParens(callee.Expression()).Kind != shimast.KindObjectLiteralExpression
  }
  return n.reads(callee, n.setters)
}

// solidArrayMethods holds the array methods that call their callback at once.
var solidArrayMethods = map[string]bool{
  "every": true, "filter": true, "find": true, "findIndex": true, "flatMap": true, "forEach": true,
  "map": true, "reduce": true, "reduceRight": true, "some": true,
}

func (s *solidState) reportReactivity(ctx *Context) {
  names := s.reactiveNames(ctx)
  reportAsync := func(node *shimast.Node) {
    if solidIsAsyncFunction(stripParens(node)) {
      ctx.Report(node, "Solid tracks this function only until it first waits; it should not be async.")
    }
  }
  for _, call := range s.calls {
    for _, argument := range names.trackedArguments(call) {
      reportAsync(argument)
    }
  }
  for _, variable := range s.variables {
    if names.destructuresUntracked(variable) {
      ctx.Report(variable.Name(), "Destructuring props or a store reads the values once, so later changes are lost.")
    }
  }
  for _, container := range s.jsxExprs {
    if container.Expression() == nil {
      continue
    }
    if solidIsChildExpression(container) {
      reportAsync(container.Expression())
    }
    if names.rendersUncalled(container) {
      ctx.Report(container.Expression(), "Call Solid signal accessors inside JSX so updates are tracked.")
    }
  }
}
