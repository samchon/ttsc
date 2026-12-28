package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// runsAfterAwait reports whether every path through fn to call, which stands in
// fn itself, passes an `await` first. Such a call runs when fn has already
// returned its promise.
//
// The answer reads syntax and errs on the side of false: a `catch` or `finally`
// block may run because the code before the first `await` threw.
func runsAfterAwait(call, fn *shimast.Node) bool {
  if fn.ModifierFlags()&shimast.ModifierFlagsAsync == 0 {
    return false
  }
  if mustAwait(call) {
    return true
  }
  for child, parent := call, call.Parent; child != fn; child, parent = parent, parent.Parent {
    if awaitsBefore(parent, child) {
      return true
    }
  }
  return false
}

// awaitsBefore reports whether parent always awaits before it comes to child, one
// of its parts.
func awaitsBefore(parent, child *shimast.Node) bool {
  switch parent.Kind {
  case shimast.KindIfStatement, shimast.KindWhileStatement:
    return child != parent.Expression() && mustAwait(parent.Expression())
  case shimast.KindConditionalExpression:
    condition := parent.AsConditionalExpression().Condition
    return child != condition && mustAwait(condition)
  case shimast.KindForStatement:
    loop := parent.AsForStatement()
    return child != loop.Initializer && (mustAwait(loop.Initializer) || child != loop.Condition && mustAwait(loop.Condition))
  case shimast.KindForInStatement, shimast.KindForOfStatement:
    loop := parent.AsForInOrOfStatement()
    return child == loop.Statement && (loop.AwaitModifier != nil || mustAwait(loop.Expression))
  case shimast.KindTryStatement, shimast.KindCaseBlock, shimast.KindDoStatement:
    return false
  case shimast.KindBindingElement:
    // Its value was read before.
    return false
  }
  awaited := false
  parent.ForEachChild(func(part *shimast.Node) bool {
    if part != child {
      awaited = mustAwait(part)
    }
    return awaited || part == child
  })
  return awaited
}

// mustAwait reports whether code that runs node and comes to its end has passed an
// `await`. A statement that leaves, such as `return`, never comes to its end.
func mustAwait(node *shimast.Node) bool {
  if node == nil || isFunctionLikeKind(node) {
    return false
  }
  switch node.Kind {
  case shimast.KindAwaitExpression,
    shimast.KindReturnStatement, shimast.KindThrowStatement, shimast.KindBreakStatement, shimast.KindContinueStatement:
    return true
  case shimast.KindIfStatement:
    statement := node.AsIfStatement()
    return mustAwait(statement.Expression) || mustAwait(statement.ThenStatement) && mustAwait(statement.ElseStatement)
  case shimast.KindConditionalExpression:
    expression := node.AsConditionalExpression()
    return mustAwait(expression.Condition) || mustAwait(expression.WhenTrue) && mustAwait(expression.WhenFalse)
  case shimast.KindBinaryExpression:
    if expression := node.AsBinaryExpression(); isShortCircuitOperator(expression.OperatorToken.Kind) {
      return mustAwait(expression.Left)
    }
  case shimast.KindCallExpression, shimast.KindPropertyAccessExpression, shimast.KindElementAccessExpression:
    // `a?.(b)` may skip all that follows its object.
    if node.Flags&shimast.NodeFlagsOptionalChain != 0 {
      return mustAwait(node.Expression())
    }
  case shimast.KindWhileStatement, shimast.KindSwitchStatement:
    return mustAwait(node.Expression())
  case shimast.KindForStatement:
    loop := node.AsForStatement()
    return mustAwait(loop.Initializer) || mustAwait(loop.Condition)
  case shimast.KindForInStatement, shimast.KindForOfStatement:
    loop := node.AsForInOrOfStatement()
    return loop.AwaitModifier != nil || mustAwait(loop.Expression)
  case shimast.KindTryStatement:
    statement := node.AsTryStatement()
    if mustAwait(statement.FinallyBlock) {
      return true
    }
    return mustAwait(statement.TryBlock) && (statement.CatchClause == nil || mustAwait(statement.CatchClause))
  case shimast.KindDoStatement, shimast.KindLabeledStatement, shimast.KindBindingElement:
    // A `break` or `continue` inside may pass over the `await`, and a default
    // value may stay unread.
    return false
  }
  return node.ForEachChild(mustAwait)
}
