// What the syntax tells about promises: which call makes, gathers or settles one,
// and whether the code takes care of it. `promise_types.go` asks the checker.
package linthost

import (
  "slices"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// namesPromise reports whether node is called `Promise`. It asks no scope: a
// library such as Bluebird is imported by that name, makes promises as well, and
// is what `spec-only` looks for.
func namesPromise(node *shimast.Node) bool {
  return identifierText(stripParens(node)) == "Promise"
}

// promiseCallMethod returns the object and the name of the method that call
// calls. A method of `Promise` that makes no promise gives none.
func promiseCallMethod(call *shimast.CallExpression) (*shimast.Node, string, bool) {
  if call == nil || call.Expression == nil {
    return nil, "", false
  }
  object, method, ok := memberParts(call.Expression)
  if !ok {
    return nil, "", false
  }
  if namesPromise(object) && !isPromiseStaticMethod(method) {
    return nil, "", false
  }
  return object, method, true
}

// promiseStaticMethod returns the static method of `Promise` that node reads.
func promiseStaticMethod(node *shimast.Node) (string, bool) {
  object, method, ok := memberParts(node)
  if !ok || !namesPromise(object) || !isPromiseStaticMethod(method) {
    return "", false
  }
  return method, true
}

func isPromiseStaticMethod(method string) bool {
  switch method {
  case "all", "allSettled", "any", "race", "reject", "resolve", "try", "withResolvers":
    return true
  }
  return false
}

// promiseAggregatorCallParts returns the object and the method of a call of
// `all`, `allSettled`, `any` or `race`.
func promiseAggregatorCallParts(call *shimast.CallExpression) (*shimast.Node, string, bool) {
  object, method, ok := memberParts(call.Expression)
  switch method {
  case "all", "allSettled", "any", "race":
    return object, method, ok
  }
  return nil, "", false
}

// callTaking returns the call that takes the function fn, or `fn.bind(...)`, as
// an argument. It returns nil when there is none.
func callTaking(fn *shimast.Node) *shimast.CallExpression {
  for {
    child, parent := outsideWrappers(fn)
    switch parent.Kind {
    case shimast.KindCallExpression:
      call := parent.AsCallExpression()
      if !slices.Contains(call.Arguments.Nodes, child) {
        return nil
      }
      return call
    case shimast.KindPropertyAccessExpression, shimast.KindElementAccessExpression:
      if _, name, _ := memberParts(parent); name != "bind" || !isCalleeOfCall(parent) {
        return nil
      }
      _, fn = outsideWrappers(parent)
    default:
      return nil
    }
  }
}

// isPromiseHandled reports whether the promise of node is awaited or returned,
// alone, through a Promise combinator or by way of the variable that keeps it.
func isPromiseHandled(ctx *Context, node *shimast.Node) bool {
  end, handled := promiseDestination(node)
  if handled || end.Parent == nil {
    return handled
  }
  var name *shimast.Node
  switch parent := end.Parent; parent.Kind {
  case shimast.KindVariableDeclaration:
    if parent.Initializer() == end {
      name = parent.Name()
    }
  case shimast.KindBinaryExpression:
    if binary := parent.AsBinaryExpression(); binary.Right == end && binary.OperatorToken.Kind == shimast.KindEqualsToken {
      name = unwrapReferenceExpression(binary.Left)
    }
  }
  if identifierText(name) == "" {
    return false
  }
  binding := lexicalScopesOf(ctx, node).bindingOf(name)
  return slices.ContainsFunc(variableReadsOf(ctx)[binding], func(reference *shimast.Node) bool {
    _, handled := promiseDestination(reference)
    return handled
  })
}

// promiseDestination follows the value of node through the expressions that pass
// it on. It returns the last of them and whether that one is awaited, returned
// or asserted by a matcher for promises.
func promiseDestination(node *shimast.Node) (*shimast.Node, bool) {
  for {
    child, parent := outsideWrappers(node)
    if parent == nil {
      return child, false
    }
    switch parent.Kind {
    case shimast.KindPropertyAccessExpression, shimast.KindElementAccessExpression:
      before, name, _ := callChainStep(parent)
      if before != child {
        return child, false
      }
      if name == "then" && isCalleeOfCall(parent) {
        // The callback runs once the promise settles.
        return parent, true
      }
      if isPromiseMatcher(name) && isExpectCall(child) {
        // The assertion takes the promise over, as upstream has it.
        return parent, true
      }
    case shimast.KindCallExpression:
    case shimast.KindArrayLiteralExpression:
      if promiseCombinatorOf(parent) == nil {
        return child, false
      }
    case shimast.KindConditionalExpression:
      if parent.AsConditionalExpression().Condition == child {
        return child, false
      }
    case shimast.KindBinaryExpression:
      binary := parent.AsBinaryExpression()
      switch binary.OperatorToken.Kind {
      case shimast.KindBarBarToken, shimast.KindQuestionQuestionToken:
        // A promise on the left is truthy, so it is the value.
      case shimast.KindAmpersandAmpersandToken, shimast.KindCommaToken:
        if binary.Right != child {
          return child, false
        }
      default:
        return child, false
      }
    case shimast.KindAwaitExpression, shimast.KindReturnStatement:
      return child, true
    case shimast.KindArrowFunction:
      return child, parent.Body() == child
    default:
      return child, false
    }
    node = parent
  }
}

// isPromiseMatcher reports whether name is a member of an `expect` of Jest,
// jest-extended, Vitest or Jasmine that settles a promise.
func isPromiseMatcher(name string) bool {
  switch name {
  case "resolves", "rejects", "toResolve", "toReject",
    "toBeRejected", "toBeRejectedWith", "toBeRejectedWithError", "toBePending", "toBeResolved", "toBeResolvedTo":
    return true
  }
  return false
}

func isExpectCall(node *shimast.Node) bool {
  node = unwrapReferenceExpression(node)
  if node.Kind != shimast.KindCallExpression {
    return false
  }
  switch identifierText(node.Expression()) {
  case "expect", "expectAsync":
    return true
  }
  return false
}

// promiseCombinatorOf returns the call that gathers the promises of an array,
// as `Promise.all([first, second])`.
func promiseCombinatorOf(array *shimast.Node) *shimast.Node {
  child, parent := outsideWrappers(array)
  if parent == nil || parent.Kind != shimast.KindCallExpression {
    return nil
  }
  call := parent.AsCallExpression()
  if call.Arguments == nil || len(call.Arguments.Nodes) == 0 || call.Arguments.Nodes[0] != child {
    return nil
  }
  switch method, _ := promiseStaticMethod(call.Expression); method {
  case "all", "allSettled", "any", "race":
    return parent
  }
  return nil
}
