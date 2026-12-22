package linthost

import (
  "fmt"
  "maps"
  "slices"
  "sort"
  "strings"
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
  fnNode := nearestFunctionNode(node.Parent)
  if fnNode == nil {
    ctx.Report(node, fmt.Sprintf("React Hook %q cannot be called at the top level.", hookName))
    return
  }
  fnName := reactFunctionName(fnNode)
  component := isReactComponentFunction(fnNode, fnName)
  hook := isReactHookName(fnName)
  if !component && !hook {
    ctx.Report(node, fmt.Sprintf("React Hook %q is called in a function that is neither a React component nor a custom Hook.", hookName))
    return
  }
  if conditional := firstConditionalHookAncestor(node, fnNode); conditional != nil {
    ctx.Report(node, fmt.Sprintf("React Hook %q is called conditionally.", hookName))
    return
  }
  if conditional := firstConditionalReturnBeforeHook(node, fnNode); conditional != nil {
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
  missing := missingReactHookDependencies(ctx, callback, collectReactHookDependencyNames(depsNode))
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
  body := reactFunctionBody(callback)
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
  node        *shimast.Node
  body        *shimast.Node
  name        string
  component   bool
  hook        bool
  // The sets hold the declared names, so that a shadowing one is not taken for
  // them.
  props       map[*shimast.Node]bool
  stateValues map[*shimast.Node]bool
  setters     map[*shimast.Node]bool
  refs        map[*shimast.Node]bool
}

type reactHooksFunctionsKey struct{}

// newReactHooksAnalyzer reports through ctx. The function table is the same for
// every rule of the family, so the walk of a file builds it once.
func newReactHooksAnalyzer(ctx *Context) *reactHooksAnalyzer {
  if cached, ok := ctx.fileValue(reactHooksFunctionsKey{}); ok {
    return &reactHooksAnalyzer{ctx: ctx, functions: cached.(map[*shimast.Node]*reactHooksFunction)}
  }
  a := &reactHooksAnalyzer{
    ctx:       ctx,
    functions: map[*shimast.Node]*reactHooksFunction{},
  }
  forEachFileNodeOf(ctx, reactFunctionKinds, func(node *shimast.Node) {
    fn := &reactHooksFunction{
      node:        node,
      body:        reactFunctionBody(node),
      name:        reactFunctionName(node),
      props:       map[*shimast.Node]bool{},
      stateValues: map[*shimast.Node]bool{},
      setters:     map[*shimast.Node]bool{},
      refs:        map[*shimast.Node]bool{},
    }
    fn.component = isReactComponentFunction(node, fn.name)
    fn.hook = isReactHookName(fn.name)
    a.functions[node] = fn
  })
  for _, fn := range a.functions {
    a.collectFunctionBindings(fn)
  }
  ctx.setFileValue(reactHooksFunctionsKey{}, a.functions)
  return a
}

func (a *reactHooksAnalyzer) checkComponentHookFactories() {
  forEachFileNodeOf(a.ctx, reactFunctionKinds, func(node *shimast.Node) {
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
    if firstConditionalHookAncestor(node, fn.node) != nil || firstConditionalReturnBeforeHook(node, fn.node) != nil {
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
  if !isEqualityOperator(binary.OperatorToken.Kind) || !isNullLiteral(other) && identifierText(stripParens(other)) != "undefined" {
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

func (a *reactHooksAnalyzer) collectFunctionBindings(fn *reactHooksFunction) {
  if fn == nil || fn.body == nil {
    return
  }
  if params := reactFunctionParameters(fn.node); params != nil && len(params.Nodes) > 0 {
    for _, name := range bindingIdentifierNodes(params.Nodes[0].Name()) {
      fn.props[name] = true
    }
  }
  walkDescendants(fn.body, func(node *shimast.Node) {
    if a.nearestFunction(node) != fn {
      return
    }
    if node == nil || node.Kind != shimast.KindVariableDeclaration {
      return
    }
    decl := node.AsVariableDeclaration()
    if decl == nil || decl.Initializer == nil {
      return
    }
    if isNamedReactCalleeFromCall(decl.Initializer, "useState") ||
      isNamedReactCalleeFromCall(decl.Initializer, "useReducer") {
      if whole := decl.Name(); identifierText(whole) != "" {
        fn.stateValues[whole] = true
      }
      for _, state := range bindingIdentifierNodes(arrayBindingElement(decl.Name(), 0)) {
        fn.stateValues[state] = true
      }
      if setter := arrayBindingElement(decl.Name(), 1); identifierText(setter) != "" {
        fn.setters[setter] = true
      }
      return
    }
    if isNamedReactCalleeFromCall(decl.Initializer, "useRef") {
      if name := decl.Name(); identifierText(name) != "" {
        fn.refs[name] = true
      }
    }
  })
}

func (a *reactHooksAnalyzer) nearestFunction(node *shimast.Node) *reactHooksFunction {
  for cur := node; cur != nil; cur = cur.Parent {
    if fn, ok := a.functions[cur]; ok {
      return fn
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

// reactFunctionKinds are the kinds isReactFunctionLike accepts.
var reactFunctionKinds = []shimast.Kind{
  shimast.KindFunctionDeclaration,
  shimast.KindFunctionExpression,
  shimast.KindArrowFunction,
}

func isReactFunctionLike(node *shimast.Node) bool {
  return node != nil && slices.Contains(reactFunctionKinds, node.Kind)
}

func reactFunctionBody(node *shimast.Node) *shimast.Node {
  if node == nil {
    return nil
  }
  switch node.Kind {
  case shimast.KindFunctionDeclaration:
    if fn := node.AsFunctionDeclaration(); fn != nil {
      return fn.Body
    }
  case shimast.KindFunctionExpression:
    if fn := node.AsFunctionExpression(); fn != nil {
      return fn.Body
    }
  case shimast.KindArrowFunction:
    if fn := node.AsArrowFunction(); fn != nil {
      return fn.Body
    }
  }
  return nil
}

func reactFunctionParameters(node *shimast.Node) *shimast.NodeList {
  if node == nil {
    return nil
  }
  switch node.Kind {
  case shimast.KindFunctionDeclaration:
    if fn := node.AsFunctionDeclaration(); fn != nil {
      return fn.Parameters
    }
  case shimast.KindFunctionExpression:
    if fn := node.AsFunctionExpression(); fn != nil {
      return fn.Parameters
    }
  case shimast.KindArrowFunction:
    if fn := node.AsArrowFunction(); fn != nil {
      return fn.Parameters
    }
  }
  return nil
}

func reactFunctionName(node *shimast.Node) string {
  if node == nil {
    return ""
  }
  switch node.Kind {
  case shimast.KindFunctionDeclaration:
    if fn := node.AsFunctionDeclaration(); fn != nil {
      if name := identifierText(fn.Name()); name != "" {
        return name
      }
    }
  case shimast.KindFunctionExpression:
    if fn := node.AsFunctionExpression(); fn != nil {
      if name := identifierText(fn.Name()); name != "" {
        return name
      }
    }
  }
  if parent := node.Parent; parent != nil {
    switch parent.Kind {
    case shimast.KindVariableDeclaration:
      if decl := parent.AsVariableDeclaration(); decl != nil && decl.Initializer == node {
        return identifierText(decl.Name())
      }
    case shimast.KindBinaryExpression:
      if expr := parent.AsBinaryExpression(); expr != nil && expr.Right == node {
        return identifierText(expr.Left)
      }
    case shimast.KindPropertyAssignment:
      if prop := parent.AsPropertyAssignment(); prop != nil && prop.Initializer == node {
        return identifierText(prop.Name())
      }
    }
  }
  return ""
}

// isReactComponentFunction reports whether node is a component: by its name, by
// the JSX it holds, or because `memo` or `forwardRef` makes one of it.
func isReactComponentFunction(node *shimast.Node, name string) bool {
  if isReactComponentName(name) || reactFunctionBodyContainsJSX(reactFunctionBody(node)) {
    return true
  }
  if node.Parent == nil || node.Parent.Kind != shimast.KindCallExpression {
    return false
  }
  call := node.Parent.AsCallExpression()
  return call.Arguments != nil && len(call.Arguments.Nodes) != 0 && call.Arguments.Nodes[0] == node &&
    (isNamedReactCallee(call.Expression, "memo") || isNamedReactCallee(call.Expression, "forwardRef"))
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

func reactFunctionBodyContainsJSX(body *shimast.Node) bool {
  found := false
  walkDescendants(body, func(node *shimast.Node) {
    if found || node == nil {
      return
    }
    switch node.Kind {
    case shimast.KindJsxElement, shimast.KindJsxSelfClosingElement, shimast.KindJsxFragment:
      found = true
    }
  })
  return found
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

func isReactHookCallee(node *shimast.Node) bool {
  return isReactHookName(reactCalleeName(node))
}

func isNamedReactCallee(node *shimast.Node, name string) bool {
  return reactCalleeName(node) == name
}

func isNamedReactCalleeFromCall(node *shimast.Node, name string) bool {
  node = stripParens(node)
  if node == nil || node.Kind != shimast.KindCallExpression {
    return false
  }
  call := node.AsCallExpression()
  return call != nil && isNamedReactCallee(call.Expression, name)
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

func firstConditionalReturnBeforeHook(node *shimast.Node, fnNode *shimast.Node) *shimast.Node {
  for cur := node; cur != nil && cur != fnNode; cur = cur.Parent {
    parent := cur.Parent
    if parent == nil || parent.Kind != shimast.KindBlock {
      continue
    }
    for _, stmt := range parentStatements(parent) {
      if stmt == cur {
        break
      }
      // A return of its own ends every path; the hook behind it never runs.
      if stmt.Kind != shimast.KindReturnStatement && statementContainsOwnReturn(stmt, fnNode) {
        return stmt
      }
    }
  }
  return nil
}

func statementContainsOwnReturn(stmt *shimast.Node, fnNode *shimast.Node) bool {
  found := false
  walkDescendants(stmt, func(node *shimast.Node) {
    if found || node == nil || node.Kind != shimast.KindReturnStatement {
      return
    }
    found = nearestFunction(node) == fnNode
  })
  return found
}

func functionContainsReactHookCall(node *shimast.Node) bool {
  found := false
  walkDescendants(reactFunctionBody(node), func(child *shimast.Node) {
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

func isEffectCallback(fnNode *shimast.Node) bool {
  if fnNode == nil || fnNode.Parent == nil || fnNode.Parent.Kind != shimast.KindCallExpression {
    return false
  }
  call := fnNode.Parent.AsCallExpression()
  return call != nil && call.Arguments != nil && len(call.Arguments.Nodes) > 0 &&
    stripParens(call.Arguments.Nodes[0]) == fnNode &&
    isNamedReactCallee(call.Expression, "useEffect")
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

func nearestFunctionNode(node *shimast.Node) *shimast.Node {
  for cur := node; cur != nil; cur = cur.Parent {
    if isReactFunctionLike(cur) {
      return cur
    }
  }
  return nil
}

// missingReactHookDependencies returns the sorted names callback reads from its
// component that a render can change and deps does not list.
//
// Only the bindings of the function around callback belong to a render. Of them
// the value stays for a ref, a setter, a constant of a primitive and a function
// that itself reads nothing a render can change.
func missingReactHookDependencies(ctx *Context, callback *shimast.Node, deps map[string]bool) []string {
  component := nearestFunction(callback)
  if component == nil {
    return nil
  }
  // A function that reaches itself is as stable as the rest of what it reads.
  stable := map[*shadowBinding]bool{}
  depth := 0
  var reactive func(fn *shimast.Node) []string
  isStable := func(binding *shadowBinding) bool {
    known, visited := stable[binding]
    if visited {
      return known
    }
    depth++
    stable[binding] = true
    result := false
    if binding.declaration.Kind == shimast.KindFunctionDeclaration {
      result = len(reactive(binding.declaration)) == 0
    } else if binding.declaration.Kind == shimast.KindVariableDeclaration {
      value := unwrapReferenceExpression(binding.declaration.Initializer())
      constant := binding.declaration.Parent.Flags&shimast.NodeFlagsConst != 0 &&
        binding.declaration.Name() == binding.name
      switch {
      case value == nil:
      case isReactFunctionLike(value):
        result = constant && len(reactive(value)) == 0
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
  reactive = func(fn *shimast.Node) []string {
    var names []string
    for _, read := range capturedReads(ctx, fn) {
      declaration := read.binding.declaration
      // `const run = useCallback(() => run())` does not depend on itself.
      if nearestFunction(declaration) == component && !nodeHolds(declaration, fn) && !isStable(read.binding) {
        names = append(names, identifierText(read.binding.name))
      }
    }
    return names
  }
  var missing []string
  for _, name := range reactive(callback) {
    if !deps[name] {
      missing = append(missing, name)
    }
  }
  sort.Strings(missing)
  return missing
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

func collectReactHookDependencyNames(depsNode *shimast.Node) map[string]bool {
  deps := map[string]bool{}
  arr := depsNode.AsArrayLiteralExpression()
  if arr == nil || arr.Elements == nil {
    return deps
  }
  for _, element := range arr.Elements.Nodes {
    name := identifierText(stripParens(element))
    if name == "" {
      name = memberAccessRootName(element)
    }
    if name != "" {
      deps[name] = true
    }
  }
  return deps
}

func memberAccessRootName(node *shimast.Node) string {
  return identifierText(memberAccessRoot(node))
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
