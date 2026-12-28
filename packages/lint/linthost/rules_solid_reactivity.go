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
  "strconv"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// solidReactiveNames holds the declared names of the values that Solid tracks,
// each as declaredName gives it. A set may hold nil, which nothing reads.
type solidReactiveNames struct {
  ctx   *Context
  state *solidState
  // accessors give their value when they are called, as signals and memos do.
  accessors map[*shimast.Node]bool
  // objects give their values by property, as a store and merged props do. Each
  // has the functions that create it, where nil is the file.
  objects map[*shimast.Node][]*shimast.Node
  // setters run a function they are given where they are called.
  setters map[*shimast.Node]bool
  // rendering holds the functions whose run evaluates JSX.
  rendering map[*shimast.Node]bool
}

func (s *solidState) reactiveNames(ctx *Context) *solidReactiveNames {
  names := &solidReactiveNames{
    ctx:       ctx,
    state:     s,
    accessors: map[*shimast.Node]bool{},
    objects:   map[*shimast.Node][]*shimast.Node{},
    setters:   map[*shimast.Node]bool{},
    rendering: map[*shimast.Node]bool{},
  }
  // The setters come first, because they decide which functions run in place.
  for _, variable := range s.variables {
    call := unwrapReferenceExpression(variable.Initializer())
    if call == nil || call.Kind != shimast.KindCallExpression {
      continue
    }
    switch s.calledExport(ctx, call) {
    case "createSignal", "createOptimistic", "createStore", "createOptimisticStore":
      names.setters[names.declaredName(solidTupleName(variable.Name(), 1))] = true
    }
  }
  for _, call := range s.calls {
    names.collectResult(call)
  }
  for _, container := range s.jsxExprs {
    names.collectRow(container)
  }
  forEachFileNodeOf(ctx, []shimast.Kind{
    shimast.KindJsxElement,
    shimast.KindJsxSelfClosingElement,
    shimast.KindJsxFragment,
  }, func(element *shimast.Node) {
    names.rendering[names.scopeOf(element)] = true
  })
  return names
}

// collectResult adds the names of the reactive values that a call of Solid makes.
func (n *solidReactiveNames) collectResult(call *shimast.Node) {
  exported := n.state.calledExport(n.ctx, call)
  if exported == "" {
    return
  }
  target := solidCapture(call)
  addObject := func(name *shimast.Node) {
    name = n.declaredName(name)
    n.objects[name] = append(n.objects[name], n.scopeOf(call))
  }
  switch exported {
  case "createSignal", "createOptimistic", "useTransition":
    n.addAccessor(solidTupleName(target, 0))
  case "createMemo", "createSelector":
    n.addAccessor(target)
  case "createStore", "createOptimisticStore", "createResource":
    addObject(solidTupleName(target, 0))
  case "mergeProps", "merge", "omit", "createMutable", "createProjection":
    addObject(target)
  case "splitProps":
    addObject(target)
    if target != nil && (target.Kind == shimast.KindArrayBindingPattern || target.Kind == shimast.KindArrayLiteralExpression) {
      for index := range target.Elements() {
        addObject(solidTupleName(target, index))
      }
    }
  case "indexArray", "mapArray":
    // `indexArray` makes a signal of the item, and `mapArray` of the index.
    arguments := call.Arguments()
    if len(arguments) < 2 {
      return
    }
    if row := stripParens(arguments[1]); isPlainFunction(row) {
      place := 0
      if exported == "mapArray" {
        place = 1
      }
      n.addAccessor(solidPlainParameter(row, place))
    }
  }
}

// collectRow adds the parameters that `<For>` and `<Index>` give to the function
// between their tags as signals.
func (n *solidReactiveNames) collectRow(container *shimast.Node) {
  if !solidIsChildExpression(container) || container.Parent.Kind != shimast.KindJsxElement {
    return
  }
  row := stripParens(container.Expression())
  if !isPlainFunction(row) {
    return
  }
  opening := container.Parent.AsJsxElement().OpeningElement
  item, index := false, false
  switch n.state.exportOf(n.ctx, opening.TagName()) {
  case "For":
    item, index = solidForSignals(opening)
  case "Index":
    item = true
  }
  if item {
    n.addAccessor(solidPlainParameter(row, 0))
  }
  if index {
    n.addAccessor(solidPlainParameter(row, 1))
  }
}

// solidForSignals reports whether `<For>` gives the item and the index of a row
// as signals. A row stands for its item, or for its place with `keyed={false}`.
// With a function for the key both can change in one row.
func solidForSignals(opening *shimast.Node) (item, index bool) {
  for _, attribute := range opening.Attributes().Properties() {
    if attribute.Kind != shimast.KindJsxAttribute || jsxAttrName(attribute.Name()) != "keyed" {
      continue
    }
    keyed := attribute.AsJsxAttribute().Initializer
    if keyed == nil || keyed.Kind != shimast.KindJsxExpression {
      break
    }
    value := stripParens(keyed.Expression())
    return value == nil || value.Kind != shimast.KindTrueKeyword, value == nil || value.Kind != shimast.KindFalseKeyword
  }
  return false, true
}

// solidPlainParameter returns the name of a parameter that takes its argument as
// it is, or nil.
func solidPlainParameter(fn *shimast.Node, index int) *shimast.Node {
  parameters := fn.Parameters()
  if index >= len(parameters) {
    return nil
  }
  parameter := parameters[index].AsParameterDeclaration()
  if parameter.Initializer != nil || parameter.DotDotDotToken != nil {
    return nil
  }
  return parameter.Name()
}

// solidCapture returns the name or the pattern that takes the result of a call,
// or nil. A call around it, as in `makePersisted(createSignal(0))`, hands on what
// it is given.
func solidCapture(call *shimast.Node) *shimast.Node {
  child, parent := outsideWrappers(call)
  for parent != nil && parent.Kind == shimast.KindCallExpression && parent.Expression() != child {
    child, parent = outsideWrappers(parent)
  }
  if parent == nil {
    return nil
  }
  switch parent.Kind {
  case shimast.KindVariableDeclaration:
    return parent.Name()
  case shimast.KindBinaryExpression:
    if assignment := parent.AsBinaryExpression(); assignment.Right == child && isAssignmentOperator(assignment.OperatorToken.Kind) {
      return stripParens(assignment.Left)
    }
  }
  return nil
}

// solidTupleName returns what a pattern binds to one element of a tuple as it is,
// or nil. An object pattern names the element by its index, as `{ 0: a }` does.
func solidTupleName(pattern *shimast.Node, index int) *shimast.Node {
  if pattern == nil {
    return nil
  }
  switch pattern.Kind {
  case shimast.KindArrayBindingPattern:
    if elements := pattern.Elements(); index < len(elements) {
      return solidBoundName(elements[index])
    }
  case shimast.KindArrayLiteralExpression:
    if elements := pattern.Elements(); index < len(elements) {
      return stripParens(elements[index])
    }
  case shimast.KindObjectBindingPattern:
    for _, element := range pattern.Elements() {
      if namesKey(element.AsBindingElement().PropertyName, strconv.Itoa(index)) {
        return solidBoundName(element)
      }
    }
  case shimast.KindObjectLiteralExpression:
    return objectPropertyValue(pattern, strconv.Itoa(index))
  }
  return nil
}

// solidBoundName returns the name of a pattern's element that takes its value as
// it is, or nil.
func solidBoundName(element *shimast.Node) *shimast.Node {
  if element.Kind != shimast.KindBindingElement {
    return nil
  }
  binding := element.AsBindingElement()
  if binding.DotDotDotToken != nil || binding.Initializer != nil {
    return nil
  }
  return binding.Name()
}

func (n *solidReactiveNames) addAccessor(name *shimast.Node) {
  n.accessors[n.declaredName(name)] = true
}

// bindingOf returns the declaration behind a name, or nil for another node and
// for a name that the file does not declare.
func (n *solidReactiveNames) bindingOf(node *shimast.Node) *lexicalBinding {
  if identifierText(node) == "" {
    return nil
  }
  return lexicalScopesOf(n.ctx, node).bindingOf(node)
}

// declaredName returns the name in the declaration behind node, or nil.
func (n *solidReactiveNames) declaredName(node *shimast.Node) *shimast.Node {
  if binding := n.bindingOf(node); binding != nil {
    return binding.name
  }
  return nil
}

// reads reports whether node is a name of the set.
func (n *solidReactiveNames) reads(node *shimast.Node, set map[*shimast.Node]bool) bool {
  name := n.declaredName(node)
  return name != nil && set[name]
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
    if len(arguments) > 1 && isPlainFunction(tracedValue(n.ctx, arguments[1])) {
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
    !strings.HasPrefix(jsxAttrName(attribute.Name()), "on")
}

// destructuresUntracked reports whether target is a pattern that takes props or a
// store apart in the function that declares them, where the read happens once. In
// another function the caller decides what tracks it, and JSX tracks what it
// holds.
func (n *solidReactiveNames) destructuresUntracked(target, source *shimast.Node) bool {
  switch target.Kind {
  case shimast.KindArrayBindingPattern, shimast.KindArrayLiteralExpression,
    shimast.KindObjectBindingPattern, shimast.KindObjectLiteralExpression:
  default:
    return false
  }
  source = stripParens(source)
  binding := n.bindingOf(source)
  if binding == nil {
    return false
  }
  scope := n.scopeOf(source)
  if !slices.Contains(n.objects[binding.name], scope) && (scope != binding.declaration.Parent || !n.isProps(binding)) {
    return false
  }
  for node := source.Parent; node != nil && node != scope; node = node.Parent {
    if node.Kind == shimast.KindJsxExpression || node.Kind == shimast.KindJsxSpreadAttribute {
      return false
    }
  }
  return true
}

// isProps reports whether a binding is the props of a component: the only
// parameter of a function, with props in its name, or with any name where the
// function renders JSX and has the name of a component.
func (n *solidReactiveNames) isProps(binding *lexicalBinding) bool {
  if binding.declaration.Kind != shimast.KindParameter {
    return false
  }
  fn := binding.declaration.Parent
  if len(fn.Parameters()) != 1 || solidPlainParameter(fn, 0) != binding.name || n.runsInPlace(fn) {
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
  component := solidFunctionName(fn)
  return component != "" && !solidIsDOMTag(component) && n.rendering[fn]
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
    if isAsyncFunction(stripParens(node)) {
      ctx.Report(node, "Solid tracks this function only until it first waits; it should not be async.")
    }
  }
  for _, call := range s.calls {
    for _, argument := range names.trackedArguments(call) {
      reportAsync(argument)
    }
  }
  checkPattern := func(target, source *shimast.Node) {
    if names.destructuresUntracked(target, source) {
      ctx.Report(target, "Destructuring props or a store reads the values once, so later changes are lost.")
    }
  }
  for _, variable := range s.variables {
    checkPattern(variable.Name(), variable.Initializer())
  }
  forEachFileNode(ctx, shimast.KindBinaryExpression, func(node *shimast.Node) {
    if assignment := node.AsBinaryExpression(); assignment.OperatorToken.Kind == shimast.KindEqualsToken {
      checkPattern(stripParens(assignment.Left), assignment.Right)
    }
  })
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
