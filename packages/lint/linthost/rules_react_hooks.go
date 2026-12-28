package linthost

import (
  "fmt"
  "maps"
  "slices"
  "sort"
  "strings"
  "sync/atomic"
  "unicode"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type reactHooksRule struct {
  name string
}

func (r reactHooksRule) Name() string { return r.name }
func (r reactHooksRule) Visits() []shimast.Kind {
  switch r.name {
  case "react/rules-of-hooks", "react/exhaustive-deps", "react/use-memo":
    return []shimast.Kind{shimast.KindCallExpression}
  }
  return []shimast.Kind{shimast.KindSourceFile}
}
func (r reactHooksRule) Check(ctx *Context, node *shimast.Node) {
  switch r.name {
  case "react/rules-of-hooks":
    checkReactRulesOfHooksCall(ctx, node)
    return
  case "react/exhaustive-deps":
    checkReactExhaustiveDepsCall(ctx, node)
    return
  case "react/use-memo":
    checkReactUseMemoCall(ctx, node)
    return
  }
  analyzer := newReactHooksAnalyzer(ctx)
  switch r.name {
  case "react/component-hook-factories":
    analyzer.checkComponentHookFactories()
  case "react/set-state-in-render":
    analyzer.checkSetStateInRender(node)
  case "react/set-state-in-effect":
    analyzer.checkSetStateInEffect(node)
  case "react/immutability":
    analyzer.checkImmutability()
  case "react/refs":
    analyzer.checkRefs(node)
  }
}

func checkReactRulesOfHooksCall(ctx *Context, node *shimast.Node) {
  call := node.AsCallExpression()
  if call == nil || !isReactHookCallee(call.Expression) {
    return
  }
  hookName := reactCalleeName(call.Expression)
  fn := newReactHooksAnalyzer(ctx).nearestFunction(node.Parent)
  if fn == nil {
    ctx.Report(node, fmt.Sprintf("React Hook %q cannot be called at the top level.", hookName))
    return
  }
  if !fn.component && !fn.hook {
    // Outside a component, the receiver of a callback decides where it runs, as
    // `renderHook(() => useCounter())` does.
    if fn.name != "" || fn.classMember || fn.insideReact {
      ctx.Report(node, fmt.Sprintf("React Hook %q is called in a function that is neither a React component nor a custom Hook.", hookName))
    }
    return
  }
  if firstConditionalHookAncestor(node, fn.node) != nil || fn.mayReturnBefore(node) {
    ctx.Report(node, fmt.Sprintf("React Hook %q is called conditionally.", hookName))
  }
}

func checkReactExhaustiveDepsCall(ctx *Context, node *shimast.Node) {
  call := node.AsCallExpression()
  if call == nil || !isReactDependencyHook(call.Expression) || call.Arguments == nil || len(call.Arguments.Nodes) < 2 {
    return
  }
  callback := stripParens(call.Arguments.Nodes[0])
  depsNode := stripParens(call.Arguments.Nodes[1])
  if !isReactFunctionLike(callback) || depsNode == nil || depsNode.Kind != shimast.KindArrayLiteralExpression {
    return
  }
  missing := missingReactHookDependencies(ctx, callback, reactDependencyPaths(depsNode))
  if len(missing) == 0 {
    return
  }
  ctx.Report(depsNode, "React Hook has missing dependencies: "+formatQuotedList(missing)+".")
}

func checkReactUseMemoCall(ctx *Context, node *shimast.Node) {
  call := node.AsCallExpression()
  if call == nil || !isNamedReactCallee(call.Expression, "useMemo") || call.Arguments == nil || len(call.Arguments.Nodes) == 0 {
    return
  }
  callback := stripParens(call.Arguments.Nodes[0])
  if !isReactFunctionLike(callback) {
    return
  }
  body := callback.Body()
  if body == nil || body.Kind != shimast.KindBlock || functionBlockHasOwnReturn(callback, body) {
    return
  }
  ctx.Report(callback, "useMemo callback must return a value.")
}

type reactHooksAnalyzer struct {
  ctx       *Context
  functions map[*shimast.Node]*reactHooksFunction
}

type reactHooksFunction struct {
  node *shimast.Node
  // name is the function's own, or that of the variable, property or parameter
  // which holds it. A member of a class has none.
  name        string
  classMember bool
  component   bool
  hook        bool
  // insideReact reports whether a component or Hook, known by its name or by
  // `memo` or `forwardRef`, holds the function.
  insideReact bool
  holdsJSX    bool
  // conditionalReturns holds for a block of the function its first statement
  // that may return and leave the statements behind it out.
  conditionalReturns map[*shimast.Node]*shimast.Node
  // The sets hold the declared names, so that a shadowing one is not taken for
  // them.
  props       map[*shimast.Node]bool
  stateValues map[*shimast.Node]bool
  setters     map[*shimast.Node]bool
  refs        map[*shimast.Node]bool
}

type reactHooksFunctionsKey struct{}

// reactHooksCollectCount counts the function tables. A test requires one for a
// file, whatever the number of Hooks and rules.
var reactHooksCollectCount atomic.Int64

// newReactHooksAnalyzer reports through ctx. The function table is the same for
// every rule of the family, so the walk of a file builds it once.
func newReactHooksAnalyzer(ctx *Context) *reactHooksAnalyzer {
  if cached, ok := ctx.fileValue(reactHooksFunctionsKey{}); ok {
    return &reactHooksAnalyzer{ctx: ctx, functions: cached.(map[*shimast.Node]*reactHooksFunction)}
  }
  reactHooksCollectCount.Add(1)
  a := &reactHooksAnalyzer{
    ctx:       ctx,
    functions: map[*shimast.Node]*reactHooksFunction{},
  }
  // An outer function comes before the ones it holds.
  forEachFileNodeOf(ctx, functionLikeKinds, func(node *shimast.Node) {
    fn := &reactHooksFunction{
      node:               node,
      name:               reactFunctionName(node),
      classMember:        isClassMemberFunction(node),
      conditionalReturns: map[*shimast.Node]*shimast.Node{},
      props:              map[*shimast.Node]bool{},
      stateValues:        map[*shimast.Node]bool{},
      setters:            map[*shimast.Node]bool{},
      refs:               map[*shimast.Node]bool{},
    }
    if outer := a.nearestFunction(node.Parent); outer != nil {
      fn.insideReact = outer.component || outer.hook || outer.insideReact
    }
    fn.component = isReactComponentName(fn.name) || isReactWrapperCallback(node)
    fn.hook = isReactHookName(fn.name)
    if parameters := node.Parameters(); len(parameters) != 0 {
      for _, name := range bindingIdentifierNodes(parameters[0].Name()) {
        fn.props[name] = true
      }
    }
    a.functions[node] = fn
  })
  forEachFileNodeOf(ctx, reactElementKinds, a.collectJSX)
  forEachFileNode(ctx, shimast.KindVariableDeclaration, a.collectDeclaration)
  forEachFileNode(ctx, shimast.KindReturnStatement, a.collectReturn)
  ctx.setFileValue(reactHooksFunctionsKey{}, a.functions)
  return a
}

// reactElementKinds are the nodes that create an element.
var reactElementKinds = []shimast.Kind{
  shimast.KindJsxElement,
  shimast.KindJsxSelfClosingElement,
  shimast.KindJsxFragment,
}

// collectJSX takes the functions around an element for components. A member of a
// class is none, and neither is a callback inside a component, such as the one of
// `items.map((item) => <li />)`.
func (a *reactHooksAnalyzer) collectJSX(node *shimast.Node) {
  for cur := node.Parent; cur != nil; cur = cur.Parent {
    if slices.Contains(reactElementKinds, cur.Kind) {
      // That element has marked the functions around both.
      return
    }
    fn := a.functions[cur]
    if fn == nil {
      continue
    }
    if fn.holdsJSX {
      return
    }
    fn.holdsJSX = true
    if !fn.classMember && !(fn.insideReact && isReactCallback(cur)) {
      fn.component = true
    }
  }
}

// isReactCallback reports whether the function is written as an argument of a
// call, as its callee or as a prop.
func isReactCallback(node *shimast.Node) bool {
  _, parent := outsideWrappers(node)
  switch parent.Kind {
  case shimast.KindCallExpression, shimast.KindNewExpression, shimast.KindJsxExpression:
    return true
  }
  return false
}

// isClassMemberFunction reports whether the function is a method or an accessor
// of a class, or the value of a property.
func isClassMemberFunction(node *shimast.Node) bool {
  switch node.Kind {
  case shimast.KindMethodDeclaration, shimast.KindGetAccessor, shimast.KindSetAccessor, shimast.KindConstructor:
    return node.Parent.Kind != shimast.KindObjectLiteralExpression
  }
  _, parent := outsideWrappers(node)
  return parent.Kind == shimast.KindPropertyDeclaration
}

// collectReturn records the statements a return can come from. A return that
// stands in a block itself ends every path, so no Hook behind it ever runs.
func (a *reactHooksAnalyzer) collectReturn(node *shimast.Node) {
  fn := a.nearestFunction(node)
  if fn == nil {
    return
  }
  for child, parent := node.Parent, node.Parent.Parent; child != fn.node; child, parent = parent, parent.Parent {
    if parent.Kind == shimast.KindBlock && fn.conditionalReturns[parent] == nil {
      fn.conditionalReturns[parent] = child
    }
  }
}

// mayReturnBefore reports whether the function can return before it comes to
// node.
func (fn *reactHooksFunction) mayReturnBefore(node *shimast.Node) bool {
  for cur := node; cur != nil && cur != fn.node; cur = cur.Parent {
    if statement := fn.conditionalReturns[cur.Parent]; statement != nil && statement.Pos() < cur.Pos() {
      return true
    }
  }
  return false
}

func (a *reactHooksAnalyzer) checkComponentHookFactories() {
  forEachFileNodeOf(a.ctx, functionLikeKinds, func(node *shimast.Node) {
    outer := a.nearestFunction(node.Parent)
    nested := a.functions[node]
    if outer == nil || nested == nil || (!outer.component && !outer.hook) || (!nested.component && !nested.hook) {
      return
    }
    if !functionContainsReactHookCall(node) {
      return
    }
    a.ctx.Report(node, "Do not define a component or Hook factory inside another component or Hook.")
  })
}

func (a *reactHooksAnalyzer) checkSetStateInRender(root *shimast.Node) {
  forEachFileNode(a.ctx, shimast.KindCallExpression, func(node *shimast.Node) {
    call := node.AsCallExpression()
    if call == nil {
      return
    }
    fn := a.nearestFunction(node)
    if fn == nil || (!fn.component && !fn.hook) || !fn.setters[a.declaredName(call.Expression)] {
      return
    }
    // A render that skips the call under some condition can come to an end.
    if firstConditionalHookAncestor(node, fn.node) != nil || fn.mayReturnBefore(node) {
      return
    }
    a.ctx.Report(node, "Do not call a state setter during render.")
  })
}

func (a *reactHooksAnalyzer) checkSetStateInEffect(root *shimast.Node) {
  forEachFileNode(a.ctx, shimast.KindCallExpression, func(node *shimast.Node) {
    call := node.AsCallExpression()
    if call == nil {
      return
    }
    callback := a.nearestFunction(node)
    if callback == nil || !isEffectCallback(callback.node) {
      return
    }
    owner := a.nearestReactFunction(callback.node.Parent)
    if owner == nil || !owner.setters[a.declaredName(call.Expression)] {
      return
    }
    a.ctx.Report(node, "Do not synchronously call a state setter inside an effect.")
  })
}

func (a *reactHooksAnalyzer) checkImmutability() {
  forEachFileNodeOf(a.ctx, writeKinds, func(node *shimast.Node) {
    switch node.Kind {
    case shimast.KindBinaryExpression:
      expr := node.AsBinaryExpression()
      if expr == nil || expr.OperatorToken == nil || !isAssignmentOperator(expr.OperatorToken.Kind) {
        return
      }
      a.reportImmutableWrite(expr.Left, node)
    case shimast.KindPrefixUnaryExpression:
      expr := node.AsPrefixUnaryExpression()
      if expr == nil || (expr.Operator != shimast.KindPlusPlusToken && expr.Operator != shimast.KindMinusMinusToken) {
        return
      }
      a.reportImmutableWrite(expr.Operand, node)
    case shimast.KindPostfixUnaryExpression:
      expr := node.AsPostfixUnaryExpression()
      if expr == nil || (expr.Operator != shimast.KindPlusPlusToken && expr.Operator != shimast.KindMinusMinusToken) {
        return
      }
      a.reportImmutableWrite(expr.Operand, node)
    }
  })
}

func (a *reactHooksAnalyzer) reportImmutableWrite(target *shimast.Node, reportNode *shimast.Node) {
  target = stripParens(target)
  if target == nil || (target.Kind != shimast.KindPropertyAccessExpression && target.Kind != shimast.KindElementAccessExpression) {
    return
  }
  fn := a.nearestReactFunction(reportNode)
  if fn == nil {
    return
  }
  root := a.declaredName(memberAccessRoot(target))
  if (!fn.props[root] && !fn.stateValues[root]) || writesThroughRef(target) {
    return
  }
  a.ctx.Report(reportNode, "Do not mutate props or state directly.")
}

// declaredName returns the name that declares what an identifier reads, or nil
// for another expression and for a name the file does not declare.
func (a *reactHooksAnalyzer) declaredName(node *shimast.Node) *shimast.Node {
  node = unwrapReferenceExpression(node)
  if identifierText(node) == "" {
    return nil
  }
  if binding := lexicalScopesOf(a.ctx, node).bindingOf(node); binding != nil {
    return binding.name
  }
  return nil
}

// writesThroughRef reports whether a member path goes through `current` of a
// value named as a ref. A component or Hook that receives one may write to it.
func writesThroughRef(target *shimast.Node) bool {
  for node := unwrapReferenceExpression(target); node != nil; {
    member, ok := referenceMemberParts(node)
    if !ok {
      return false
    }
    node = unwrapReferenceExpression(member.object)
    if member.staticKey == nil || *member.staticKey != "current" || node == nil {
      continue
    }
    name := identifierText(node)
    if owner, ok := referenceMemberParts(node); ok && owner.staticKey != nil {
      name = *owner.staticKey
    }
    if name == "ref" || strings.HasSuffix(name, "Ref") {
      return true
    }
  }
  return false
}

func (a *reactHooksAnalyzer) checkRefs(root *shimast.Node) {
  type initialization struct{ guard, ref *shimast.Node }
  initialized := map[initialization]bool{}
  forEachFileNode(a.ctx, shimast.KindPropertyAccessExpression, func(node *shimast.Node) {
    access := node.AsPropertyAccessExpression()
    if access == nil || identifierText(access.Name()) != "current" {
      return
    }
    fn := a.nearestFunction(node)
    if fn == nil || (!fn.component && !fn.hook) {
      return
    }
    ref := a.declaredName(memberAccessRoot(node))
    if !fn.refs[ref] || refNullCheck(node) != nil {
      return
    }
    // The first write under a check of the same ref initializes it once.
    if guard := a.refInitializationGuard(node, ref, fn.node); guard != nil && !initialized[initialization{guard, ref}] {
      initialized[initialization{guard, ref}] = true
      return
    }
    a.ctx.Report(node, "Do not read or write ref.current during render.")
  })
}

// refNullCheck returns the `if` whose whole condition compares access with
// `null` or `undefined`, or nil.
func refNullCheck(access *shimast.Node) *shimast.Node {
  operand, comparison := outsideWrappers(access)
  if comparison == nil || comparison.Kind != shimast.KindBinaryExpression {
    return nil
  }
  binary := comparison.AsBinaryExpression()
  other := binary.Left
  if other == operand {
    other = binary.Right
  }
  if !isEqualityOperator(binary.OperatorToken.Kind) || !isNullLiteral(other) && !readsUndefined(other) {
    return nil
  }
  condition, statement := outsideWrappers(comparison)
  if statement == nil || statement.Kind != shimast.KindIfStatement || statement.Expression() != condition {
    return nil
  }
  return statement
}

// refInitializationGuard returns the `if` around an assignment to access that
// tests the same ref for a missing value, or nil.
func (a *reactHooksAnalyzer) refInitializationGuard(access, ref, fn *shimast.Node) *shimast.Node {
  target, assignment := outsideWrappers(access)
  if assignment == nil || assignment.Kind != shimast.KindBinaryExpression {
    return nil
  }
  binary := assignment.AsBinaryExpression()
  if binary.Left != target || binary.OperatorToken.Kind != shimast.KindEqualsToken {
    return nil
  }
  for child, parent := assignment, assignment.Parent; parent != nil && parent != fn; child, parent = parent, parent.Parent {
    if parent.Kind != shimast.KindIfStatement || parent.Expression() == child {
      continue
    }
    condition := unwrapReferenceExpression(parent.Expression())
    if condition.Kind == shimast.KindPrefixUnaryExpression {
      // `!ref.current` is reported itself, so its write is not repeated.
      unary := condition.AsPrefixUnaryExpression()
      if unary.Operator == shimast.KindExclamationToken && a.readsCurrentOf(unary.Operand, ref) {
        return parent
      }
      continue
    }
    if condition.Kind != shimast.KindBinaryExpression {
      continue
    }
    comparison := condition.AsBinaryExpression()
    for _, side := range []*shimast.Node{comparison.Left, comparison.Right} {
      if a.readsCurrentOf(side, ref) && refNullCheck(unwrapReferenceExpression(side)) == parent {
        return parent
      }
    }
  }
  return nil
}

// readsCurrentOf reports whether node is `current` of the declared ref.
func (a *reactHooksAnalyzer) readsCurrentOf(node, ref *shimast.Node) bool {
  node = unwrapReferenceExpression(node)
  return node != nil && node.Kind == shimast.KindPropertyAccessExpression &&
    identifierText(node.Name()) == "current" && a.declaredName(node.Expression()) == ref
}

// collectDeclaration records the state, the setter and the ref a variable of a
// function holds.
func (a *reactHooksAnalyzer) collectDeclaration(node *shimast.Node) {
  declaration := node.AsVariableDeclaration()
  value := unwrapReferenceExpression(declaration.Initializer)
  if value == nil || value.Kind != shimast.KindCallExpression {
    return
  }
  fn := a.nearestFunction(node)
  if fn == nil {
    return
  }
  switch name := declaration.Name(); reactCalleeName(value.AsCallExpression().Expression) {
  case "useState", "useReducer":
    if identifierText(name) != "" {
      fn.stateValues[name] = true
    }
    for _, state := range bindingIdentifierNodes(arrayBindingElement(name, 0)) {
      fn.stateValues[state] = true
    }
    if setter := arrayBindingElement(name, 1); identifierText(setter) != "" {
      fn.setters[setter] = true
    }
  case "useRef":
    if identifierText(name) != "" {
      fn.refs[name] = true
    }
  }
}

func (a *reactHooksAnalyzer) nearestFunction(node *shimast.Node) *reactHooksFunction {
  for cur := node; cur != nil; cur = cur.Parent {
    if isFunctionLikeKind(cur) {
      return a.functions[cur]
    }
  }
  return nil
}

func (a *reactHooksAnalyzer) nearestReactFunction(node *shimast.Node) *reactHooksFunction {
  for cur := node; cur != nil; cur = cur.Parent {
    if fn, ok := a.functions[cur]; ok && (fn.component || fn.hook) {
      return fn
    }
  }
  return nil
}

// isReactFunctionLike reports whether node is a function that can stand as a
// value.
func isReactFunctionLike(node *shimast.Node) bool {
  if node == nil {
    return false
  }
  switch node.Kind {
  case shimast.KindFunctionDeclaration, shimast.KindFunctionExpression, shimast.KindArrowFunction:
    return true
  }
  return false
}

// reactFunctionName returns the name a function has or gets where it is written,
// or "". `UI.useThing = () => {}` names a Hook like a variable does.
func reactFunctionName(node *shimast.Node) string {
  switch node.Kind {
  case shimast.KindFunctionDeclaration:
    return identifierText(node.Name())
  case shimast.KindFunctionExpression:
    if name := identifierText(node.Name()); name != "" {
      return name
    }
  case shimast.KindMethodDeclaration, shimast.KindGetAccessor, shimast.KindSetAccessor:
    if node.Parent.Kind != shimast.KindObjectLiteralExpression {
      return ""
    }
    name, _ := staticPropertyName(node.Name())
    return name
  case shimast.KindConstructor:
    return ""
  }
  child, parent := outsideWrappers(node)
  switch parent.Kind {
  case shimast.KindVariableDeclaration, shimast.KindBindingElement, shimast.KindParameter:
    if parent.Initializer() == child {
      return identifierText(parent.Name())
    }
  case shimast.KindPropertyAssignment:
    name, _ := staticPropertyName(parent.Name())
    return name
  case shimast.KindBinaryExpression:
    assignment := parent.AsBinaryExpression()
    if assignment.Right != child || !isAssignmentOperator(assignment.OperatorToken.Kind) {
      return ""
    }
    target := unwrapReferenceExpression(assignment.Left)
    if member, ok := referenceMemberParts(target); ok && member.staticKey != nil {
      return *member.staticKey
    }
    return identifierText(target)
  }
  return ""
}

// isReactWrapperCallback reports whether `memo` or `forwardRef` makes a component
// of the function.
func isReactWrapperCallback(node *shimast.Node) bool {
  child, parent := outsideWrappers(node)
  if parent.Kind != shimast.KindCallExpression {
    return false
  }
  call := parent.AsCallExpression()
  if arguments := parent.Arguments(); len(arguments) == 0 || arguments[0] != child {
    return false
  }
  return isNamedReactCallee(call.Expression, "memo") || isNamedReactCallee(call.Expression, "forwardRef")
}

func isReactComponentName(name string) bool {
  if name == "" {
    return false
  }
  first, _ := reactHooksFirstRune(name)
  return unicode.IsUpper(first)
}

func isReactHookName(name string) bool {
  if len(name) < 4 || !strings.HasPrefix(name, "use") {
    return false
  }
  r, _ := reactHooksFirstRune(name[3:])
  return unicode.IsUpper(r) || unicode.IsDigit(r)
}

func reactHooksFirstRune(text string) (rune, int) {
  for i, r := range text {
    return r, i
  }
  return 0, 0
}

func reactCalleeName(node *shimast.Node) string {
  node = stripParens(node)
  if name := identifierText(node); name != "" {
    return name
  }
  if node != nil && node.Kind == shimast.KindPropertyAccessExpression {
    access := node.AsPropertyAccessExpression()
    if access != nil {
      return identifierText(access.Name())
    }
  }
  return ""
}

// isReactHookCallee reports whether node names a Hook. A member counts only when
// its object has the name of a namespace: `React.useState` is a Hook, while
// `app.useGlobalPipes` is a method that `use` happens to start.
func isReactHookCallee(node *shimast.Node) bool {
  node = stripParens(node)
  if !isReactHookName(reactCalleeName(node)) {
    return false
  }
  return node.Kind != shimast.KindPropertyAccessExpression ||
    isReactComponentName(identifierText(stripParens(node.Expression())))
}

func isNamedReactCallee(node *shimast.Node, name string) bool {
  return reactCalleeName(node) == name
}

func isReactDependencyHook(node *shimast.Node) bool {
  switch reactCalleeName(node) {
  case "useEffect", "useLayoutEffect", "useInsertionEffect", "useMemo", "useCallback":
    return true
  }
  return false
}

// firstConditionalHookAncestor returns the nearest construct below stop that may
// skip or repeat node. The part a construct always evaluates once, such as the
// condition of an `if`, is not conditional by it.
func firstConditionalHookAncestor(node *shimast.Node, stop *shimast.Node) *shimast.Node {
  for child, cur := node, node.Parent; cur != nil && cur != stop; child, cur = cur, cur.Parent {
    conditional := false
    switch cur.Kind {
    case shimast.KindIfStatement, shimast.KindSwitchStatement:
      conditional = cur.Expression() != child
    case shimast.KindConditionalExpression:
      conditional = cur.AsConditionalExpression().Condition != child
    case shimast.KindForStatement:
      conditional = cur.AsForStatement().Initializer != child
    case shimast.KindForInStatement, shimast.KindForOfStatement:
      conditional = cur.AsForInOrOfStatement().Expression != child
    case shimast.KindWhileStatement, shimast.KindDoStatement, shimast.KindCatchClause:
      conditional = true
    case shimast.KindBindingElement:
      conditional = cur.Initializer() == child
    case shimast.KindCallExpression:
      conditional = cur.Flags&shimast.NodeFlagsOptionalChain != 0 && cur.Expression() != child
    case shimast.KindBinaryExpression:
      expression := cur.AsBinaryExpression()
      switch expression.OperatorToken.Kind {
      case shimast.KindAmpersandAmpersandToken, shimast.KindBarBarToken, shimast.KindQuestionQuestionToken,
        shimast.KindAmpersandAmpersandEqualsToken, shimast.KindBarBarEqualsToken, shimast.KindQuestionQuestionEqualsToken:
        conditional = expression.Right == child
      }
    }
    if conditional {
      return cur
    }
  }
  return nil
}

func functionContainsReactHookCall(node *shimast.Node) bool {
  found := false
  walkDescendants(node.Body(), func(child *shimast.Node) {
    if found || child == nil || child == node || child.Kind != shimast.KindCallExpression {
      return
    }
    call := child.AsCallExpression()
    if call != nil && isReactHookCallee(call.Expression) {
      found = true
    }
  })
  return found
}

func isEffectCallback(node *shimast.Node) bool {
  child, parent := outsideWrappers(node)
  if parent.Kind != shimast.KindCallExpression {
    return false
  }
  arguments := parent.Arguments()
  if len(arguments) == 0 || arguments[0] != child {
    return false
  }
  switch reactCalleeName(parent.AsCallExpression().Expression) {
  case "useEffect", "useLayoutEffect", "useInsertionEffect":
    return true
  }
  return false
}

func functionBlockHasOwnReturn(fnNode *shimast.Node, body *shimast.Node) bool {
  found := false
  walkDescendants(body, func(node *shimast.Node) {
    if found {
      return
    }
    if node != body && isReactFunctionLike(node) {
      return
    }
    if node.Kind == shimast.KindReturnStatement && nearestFunction(node) == fnNode {
      found = true
    }
  })
  return found
}

// missingReactHookDependencies returns the sorted values callback reads from its
// component that a render can change and deps does not cover: a name, or a member
// such as `props.a`. An object that is missing stands for its members.
//
// Only the bindings of the function around callback belong to a render. Of them
// the value stays for a ref, a setter, a constant of a primitive and a function
// that itself reads nothing a render can change.
func missingReactHookDependencies(ctx *Context, callback *shimast.Node, deps [][]string) []string {
  component := nearestFunction(callback)
  if component == nil {
    return nil
  }
  // A function that reaches itself is as stable as the rest of what it reads.
  stable := map[*shadowBinding]bool{}
  depth := 0
  var reactive func(fn *shimast.Node) bool
  isStable := func(binding *shadowBinding) bool {
    known, visited := stable[binding]
    if visited {
      return known
    }
    depth++
    stable[binding] = true
    result := false
    if binding.declaration.Kind == shimast.KindFunctionDeclaration {
      result = !reactive(binding.declaration)
    } else if binding.declaration.Kind == shimast.KindVariableDeclaration {
      value := unwrapReferenceExpression(binding.declaration.Initializer())
      constant := binding.declaration.Parent.Flags&shimast.NodeFlagsConst != 0 &&
        binding.declaration.Name() == binding.name
      switch {
      case value == nil:
      case isReactFunctionLike(value):
        result = constant && !reactive(value)
      case value.Kind == shimast.KindCallExpression:
        result = isStableReactHookResult(value, binding)
      default:
        result = constant && isLiteralExpression(value) && value.Kind != shimast.KindRegularExpressionLiteral
      }
    }
    stable[binding] = result
    if depth--; depth == 0 && !result {
      // What was found stable on the way may have counted on this binding.
      maps.DeleteFunc(stable, func(_ *shadowBinding, kept bool) bool { return kept })
    }
    return result
  }
  changes := func(read capturedRead, fn *shimast.Node) bool {
    declaration := read.binding.declaration
    // `const run = useCallback(() => run())` does not depend on itself.
    return nearestFunction(declaration) == component && !nodeHolds(declaration, fn) && !isStable(read.binding)
  }
  reactive = func(fn *shimast.Node) bool {
    return slices.ContainsFunc(capturedReads(ctx, fn), func(read capturedRead) bool { return changes(read, fn) })
  }
  var missing [][]string
  for _, read := range allCapturedReads(ctx, callback) {
    for _, path := range reactReadPaths(read.reference, "current") {
      if !reactPathCovered(deps, path.parts) && !reactPathCovered(missing, path.parts[:path.named]) && changes(read, callback) {
        missing = append(missing, path.parts[:path.named])
      }
    }
  }
  var names []string
  for i, path := range missing {
    // A later read may have named an object of this path.
    if !reactPathCovered(missing[i+1:], path) {
      names = append(names, strings.Join(path, "."))
    }
  }
  sort.Strings(names)
  return names
}

// isStableReactHookResult reports whether binding holds the part of a hook's
// result that React keeps between renders.
func isStableReactHookResult(call *shimast.Node, binding *shadowBinding) bool {
  switch reactCalleeName(call.AsCallExpression().Expression) {
  case "useRef", "useEffectEvent":
    return binding.declaration.Name() == binding.name
  case "useState", "useReducer", "useTransition", "useActionState":
    return arrayBindingElement(binding.declaration.Name(), 1) == binding.name
  }
  return false
}

// arrayBindingElement returns the name at index of an array pattern, or nil for
// a hole and for any other name.
func arrayBindingElement(name *shimast.Node, index int) *shimast.Node {
  if name == nil || name.Kind != shimast.KindArrayBindingPattern {
    return nil
  }
  pattern := name.AsBindingPattern()
  if pattern.Elements == nil || index >= len(pattern.Elements.Nodes) {
    return nil
  }
  element := pattern.Elements.Nodes[index]
  if element.Kind != shimast.KindBindingElement {
    return nil
  }
  return element.Name()
}

// reactDependencyPaths returns what the entries of a dependency array list, each
// as a name with the members taken from it.
func reactDependencyPaths(depsNode *shimast.Node) [][]string {
  var paths [][]string
  var list func(node *shimast.Node)
  // pathOf reports false for a member whose key only the running code knows. Its
  // path stands for every member of the object, and the key is listed as well.
  var pathOf func(node *shimast.Node) ([]string, bool)
  pathOf = func(node *shimast.Node) ([]string, bool) {
    node = unwrapReferenceExpression(node)
    if node == nil {
      return nil, false
    }
    if name := identifierText(node); name != "" {
      return []string{name}, true
    }
    member, ok := referenceMemberParts(node)
    if !ok {
      return nil, false
    }
    path, known := pathOf(member.object)
    switch {
    case member.staticKey == nil:
      list(member.dynamicKey)
      return path, false
    case !known:
      return path, false
    }
    return append(path, *member.staticKey), true
  }
  list = func(node *shimast.Node) {
    if path, _ := pathOf(node); len(path) != 0 {
      paths = append(paths, path)
    }
  }
  if elements := depsNode.AsArrayLiteralExpression().Elements; elements != nil {
    for _, element := range elements.Nodes {
      list(element)
    }
  }
  return paths
}

// reactReadPath is the value that a callback reads: a name with the members taken
// from it. The first named parts are what the callback depends on. A method call
// passes its object, so it depends on the object, but an entry that lists the
// method covers the call too. The same holds for the member that reactReadPaths
// stops at.
type reactReadPath struct {
  parts []string
  named int
}

// reactReadPaths returns the values that the read of a name takes. A pattern that
// takes the name apart reads each member it lists.
//
// The reader depends on the object of a member named stop and not on the member.
// React keeps a ref and writes its `current` without a render. An empty stop
// names no member.
func reactReadPaths(reference *shimast.Node, stop string) []reactReadPath {
  parts := []string{identifierText(reference)}
  stopped := 0
  take := func(parts []string, name string) reactReadPath {
    path := reactReadPath{append(slices.Clone(parts), name), len(parts) + 1}
    if stopped != 0 {
      path.named = stopped
    } else if stop != "" && name == stop {
      path.named = len(parts)
    }
    return path
  }
  whole := []reactReadPath{{parts, len(parts)}}
  node, parent := outsideWrappers(reference)
  for parent != nil {
    member, ok := referenceMemberParts(parent)
    if !ok || member.object != node || member.staticKey == nil {
      break
    }
    path := take(parts, *member.staticKey)
    if path.named < len(path.parts) {
      stopped = path.named
    }
    node, parent = outsideWrappers(parent)
    if parent != nil && parent.Kind == shimast.KindCallExpression && parent.Expression() == node {
      return []reactReadPath{{path.parts, min(path.named, len(parts))}}
    }
    parts, whole = path.parts, []reactReadPath{path}
  }
  if parent == nil || parent.Kind != shimast.KindVariableDeclaration || parent.Initializer() != node ||
    parent.Name().Kind != shimast.KindObjectBindingPattern {
    return whole
  }
  var members []reactReadPath
  for _, element := range parent.Name().AsBindingPattern().Elements.Nodes {
    binding := element.AsBindingElement()
    key := binding.PropertyName
    if key == nil {
      key = element.Name()
    }
    name, ok := staticPropertyName(key)
    if !ok || binding.DotDotDotToken != nil {
      return whole
    }
    members = append(members, take(parts, name))
  }
  if len(members) == 0 {
    return whole
  }
  return members
}

// reactPathCovered reports whether one of paths is path or an object that path
// goes through.
func reactPathCovered(paths [][]string, path []string) bool {
  return slices.ContainsFunc(paths, func(listed []string) bool {
    return len(listed) <= len(path) && slices.Equal(listed, path[:len(listed)])
  })
}

// memberAccessRoot returns the identifier a chain of members starts at, or nil.
func memberAccessRoot(node *shimast.Node) *shimast.Node {
  node = unwrapReferenceExpression(node)
  for node != nil {
    switch node.Kind {
    case shimast.KindIdentifier:
      return node
    case shimast.KindPropertyAccessExpression, shimast.KindElementAccessExpression:
      node = unwrapReferenceExpression(node.Expression())
    default:
      return nil
    }
  }
  return nil
}

func formatQuotedList(names []string) string {
  quoted := make([]string, len(names))
  for i, name := range names {
    quoted[i] = fmt.Sprintf("%q", name)
  }
  return strings.Join(quoted, ", ")
}

func init() {
  Register(reactHooksRule{name: "react/rules-of-hooks"})
  Register(reactHooksRule{name: "react/exhaustive-deps"})
  Register(reactHooksRule{name: "react/component-hook-factories"})
  Register(reactHooksRule{name: "react/set-state-in-render"})
  Register(reactHooksRule{name: "react/set-state-in-effect"})
  Register(reactHooksRule{name: "react/immutability"})
  Register(reactHooksRule{name: "react/refs"})
  Register(reactHooksRule{name: "react/use-memo"})
}
