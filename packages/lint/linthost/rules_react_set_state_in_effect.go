package linthost

import (
  "maps"
  "slices"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// checkSetStateInEffect reports the state that an effect sets before it returns.
//
// The rule follows ValidateNoSetStateInEffects of the React Compiler, which
// reports once for an effect, while every such call is reported here.
// https://react.dev/reference/eslint-plugin-react-hooks/lints/set-state-in-effect
func (a *reactHooksAnalyzer) checkSetStateInEffect() {
  const message = "Do not synchronously call a state setter inside an effect."
  search := &stateSetterSearch{reactHooksAnalyzer: a, known: map[*shimast.Node]bool{}}
  forEachFileNode(a.ctx, shimast.KindCallExpression, func(node *shimast.Node) {
    arguments := node.Arguments()
    if len(arguments) == 0 || !isEffectHook(node.Expression()) {
      return
    }
    owner := a.nearestReactFunction(node)
    if owner == nil {
      return
    }
    effect := unwrapReferenceExpression(arguments[0])
    if isReactFunctionLike(effect) {
      for _, call := range search.settingCalls(effect, owner) {
        a.ctx.Report(call, message)
      }
    } else if value := tracedValue(a.ctx, effect); !owner.setters[a.declaredName(value)] && search.setsState(value, owner) {
      a.ctx.Report(arguments[0], message)
    }
  })
}

func isEffectHook(callee *shimast.Node) bool {
  switch reactCalleeName(callee) {
  case "useEffect", "useLayoutEffect", "useInsertionEffect":
    return true
  }
  return false
}

// stateSetterSearch finds the functions of a component that set its state when
// they are called.
type stateSetterSearch struct {
  *reactHooksAnalyzer
  // known holds the functions that were searched. One that is still open counts
  // as setting no state.
  known map[*shimast.Node]bool
  depth int
}

// setsState reports whether a call of node sets state of owner before it returns.
// node may name a setter, or a function of owner that calls one, also through
// `useCallback` and `useEffectEvent`.
//
// A function declared further inside is left out, as upstream does. An effect
// often declares one to hand it to a timer.
func (s *stateSetterSearch) setsState(node *shimast.Node, owner *reactHooksFunction) bool {
  value := tracedValue(s.ctx, node)
  if owner.setters[s.declaredName(value)] {
    return true
  }
  if value == nil || nearestFunction(value) != owner.node {
    return false
  }
  if sets, searched := s.known[value]; searched {
    return sets
  }
  s.known[value] = false
  s.depth++
  sets := false
  switch {
  case value.Kind == shimast.KindCallExpression:
    if name := reactCalleeName(value.Expression()); name == "useCallback" || name == "useEffectEvent" {
      arguments := value.Arguments()
      sets = len(arguments) != 0 && s.setsState(arguments[0], owner)
    }
  case isReactFunctionLike(value):
    sets = len(s.settingCalls(value, owner)) != 0
  }
  s.known[value] = sets
  if s.depth--; s.depth == 0 && sets {
    // What was found to set no state on the way may have met an open function.
    maps.DeleteFunc(s.known, func(_ *shimast.Node, found bool) bool { return !found })
  }
  return sets
}

// settingCalls returns the calls with which fn sets state of owner before it
// returns, in the order of the text.
//
// A call under a condition that reads a ref is left out. So is every call when the
// first one stores what a ref gave: a measured size has no other way into the
// state.
func (s *stateSetterSearch) settingCalls(fn *shimast.Node, owner *reactHooksFunction) []*shimast.Node {
  if isGeneratorFunction(fn) {
    // The call only makes the generator.
    return nil
  }
  var calls []*shimast.Node
  var refs *refReads
  storesRef := false
  walkFunctionBody(fn, func(node *shimast.Node) {
    if storesRef || node.Kind != shimast.KindCallExpression || !s.setsState(node.Expression(), owner) || runsAfterAwait(node, fn) {
      return
    }
    if refs == nil {
      refs = newRefReads(s.reactHooksAnalyzer, fn, owner)
    }
    if arguments := node.Arguments(); len(arguments) != 0 && refs.reads(arguments[0]) {
      storesRef = len(calls) == 0
    } else if !refs.controls(node) {
      calls = append(calls, node)
    }
  })
  return calls
}

// refReads tells which expressions of one function take their value from a ref of
// its component. A value that a call puts into an object, as `list.push(value)`
// does, is not followed.
type refReads struct {
  analyzer *reactHooksAnalyzer
  fn       *shimast.Node
  owner    *reactHooksFunction
  // derived holds the declared names whose value comes from a ref.
  derived map[*shimast.Node]bool
}

func newRefReads(a *reactHooksAnalyzer, fn *shimast.Node, owner *reactHooksFunction) *refReads {
  refs := &refReads{analyzer: a, fn: fn, owner: owner, derived: map[*shimast.Node]bool{}}
  // A loop may read a name above the place that writes it.
  for size := -1; size != len(refs.derived); {
    size = len(refs.derived)
    walkFunctionBody(fn, refs.collect)
  }
  return refs
}

// collect records the names that node gives a value from a ref. An assignment
// under a condition that reads a ref counts as well, because the ref chooses the
// value.
func (r *refReads) collect(node *shimast.Node) {
  var target, value *shimast.Node
  chosen := false
  switch node.Kind {
  case shimast.KindVariableDeclaration:
    target, value = node.Name(), node.Initializer()
  case shimast.KindBinaryExpression:
    if expression := node.AsBinaryExpression(); isAssignmentOperator(expression.OperatorToken.Kind) {
      target, value = expression.Left, expression.Right
      chosen = r.controls(node)
    }
  case shimast.KindForInStatement, shimast.KindForOfStatement:
    loop := node.AsForInOrOfStatement()
    target, value = loop.Initializer, loop.Expression
    if target.Kind == shimast.KindVariableDeclarationList {
      target = target.AsVariableDeclarationList().Declarations.Nodes[0].Name()
    }
  }
  if value == nil || !chosen && !r.reads(value) {
    return
  }
  if target.Parent.Kind == shimast.KindVariableDeclaration {
    for _, name := range bindingIdentifierNodes(target) {
      r.derived[name] = true
    }
    return
  }
  forEachAssignmentTarget(target, func(written *shimast.Node) {
    if name := r.analyzer.declaredName(memberAccessRoot(written)); name != nil {
      r.derived[name] = true
    }
  })
}

// reads reports whether node, or a function inside it, names a ref or a value that
// comes from one. The member `current` of a value named as a ref counts too.
func (r *refReads) reads(node *shimast.Node) bool {
  found := false
  walkDescendants(node, func(child *shimast.Node) {
    switch {
    case found:
    case child.Kind == shimast.KindPropertyAccessExpression || child.Kind == shimast.KindElementAccessExpression:
      found = goesThroughRef(child)
    case isValueReference(child):
      name := r.analyzer.declaredName(child)
      found = r.owner.refs[name] || r.derived[name]
    }
  })
  return found
}

// controls reports whether the condition that decides last whether node runs reads
// a ref.
func (r *refReads) controls(node *shimast.Node) bool {
  return slices.ContainsFunc(controllingTests(node, r.fn), r.reads)
}

// controllingTests returns what is tested last before control comes to node inside
// fn: the condition around it, or the one of an earlier `return`.
func controllingTests(node, fn *shimast.Node) []*shimast.Node {
  construct := firstConditionalHookAncestor(node, fn)
  for child := node; child != construct && child != fn; child = child.Parent {
    if !child.Parent.CanHaveStatements() {
      continue
    }
    var last *shimast.Node
    for _, statement := range child.Parent.Statements() {
      if statement.Pos() >= child.Pos() {
        break
      }
      if !isFunctionLikeKind(statement) {
        walkConsistentReturnBody(statement, func(leaving *shimast.Node) { last = leaving })
      }
    }
    if last != nil {
      return controllingTests(last, fn)
    }
  }
  if construct == nil {
    return nil
  }
  switch construct.Kind {
  case shimast.KindIfStatement, shimast.KindWhileStatement, shimast.KindDoStatement,
    shimast.KindForInStatement, shimast.KindForOfStatement, shimast.KindCallExpression:
    return []*shimast.Node{construct.Expression()}
  case shimast.KindConditionalExpression:
    return []*shimast.Node{construct.AsConditionalExpression().Condition}
  case shimast.KindBinaryExpression:
    return []*shimast.Node{construct.AsBinaryExpression().Left}
  case shimast.KindForStatement:
    return []*shimast.Node{construct.AsForStatement().Condition}
  case shimast.KindSwitchStatement:
    tests := []*shimast.Node{construct.Expression()}
    for _, clause := range construct.AsSwitchStatement().CaseBlock.AsCaseBlock().Clauses.Nodes {
      if clause.Kind == shimast.KindCaseClause {
        tests = append(tests, clause.Expression())
      }
    }
    return tests
  }
  return nil
}
