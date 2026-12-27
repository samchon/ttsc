// noPromiseExecutorReturn rejects values returned by the callback passed as
// the first argument to the global Promise constructor. Promise ignores its
// executor's return value, so a value return almost always reflects a missing
// resolve/reject call or an accidentally concise arrow body.
//
// A local class, variable, import, or parameter named Promise is a different
// constructor and remains untouched. The rule walks every statement nested
// inside the executor, but stops at nested function-like boundaries so those
// functions retain their own return scopes.
// https://eslint.org/docs/latest/rules/no-promise-executor-return
package linthost

import (
  "encoding/json"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

const noPromiseExecutorReturnMessage = "Return values from promise executor functions cannot be read."

type noPromiseExecutorReturn struct{ optionsRule }

type noPromiseExecutorReturnOptions struct {
  AllowVoid bool `json:"allowVoid"`
}

var noPromiseExecutorReturnOptionsCache = newJSONOptionsCache[noPromiseExecutorReturnOptions](nil)

func (noPromiseExecutorReturn) ValidateOptions(raw json.RawMessage) error {
  return noPromiseExecutorReturnOptionsCache.validate(raw)
}

func (noPromiseExecutorReturn) Name() string { return "no-promise-executor-return" }
func (noPromiseExecutorReturn) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindNewExpression}
}
func (noPromiseExecutorReturn) Check(ctx *Context, node *shimast.Node) {
  expression := node.AsNewExpression()
  if expression == nil || expression.Arguments == nil || len(expression.Arguments.Nodes) == 0 {
    return
  }
  if !readsBareGlobal(ctx, expression.Expression, "Promise") {
    return
  }

  executor := stripParens(expression.Arguments.Nodes[0])
  if executor == nil || (executor.Kind != shimast.KindArrowFunction && executor.Kind != shimast.KindFunctionExpression) {
    return
  }
  body := executor.Body()
  if body == nil {
    return
  }

  options, _ := noPromiseExecutorReturnOptionsCache.getForContext(ctx)
  if executor.Kind == shimast.KindArrowFunction && body.Kind != shimast.KindBlock {
    reportPromiseExecutorReturn(ctx, body, body, options)
    return
  }
  walkPromiseExecutorReturns(body, func(returnNode, value *shimast.Node) {
    reportPromiseExecutorReturn(ctx, returnNode, value, options)
  })
}

// walkPromiseExecutorReturns visits all explicit return statements owned by
// root. Nested control-flow statements are traversed naturally; nested
// functions are pruned because their return values belong to another call.
func walkPromiseExecutorReturns(root *shimast.Node, visit func(returnNode, value *shimast.Node)) {
  if root == nil {
    return
  }
  var walk func(*shimast.Node)
  walk = func(node *shimast.Node) {
    if node == nil {
      return
    }
    if node != root && isFunctionLikeKind(node) {
      return
    }
    if node.Kind == shimast.KindReturnStatement {
      statement := node.AsReturnStatement()
      if statement != nil && statement.Expression != nil {
        visit(node, statement.Expression)
      }
      return
    }
    node.ForEachChild(func(child *shimast.Node) bool {
      walk(child)
      return false
    })
  }
  walk(root)
}

func reportPromiseExecutorReturn(
  ctx *Context,
  reportNode *shimast.Node,
  value *shimast.Node,
  options noPromiseExecutorReturnOptions,
) {
  if options.AllowVoid && isExplicitVoidExpression(value) {
    return
  }
  ctx.Report(reportNode, noPromiseExecutorReturnMessage)
}

func isExplicitVoidExpression(node *shimast.Node) bool {
  node = stripParens(node)
  return node != nil && node.Kind == shimast.KindVoidExpression
}

func init() {
  Register(noPromiseExecutorReturn{})
}
