// unicorn/prefer-ternary: when the two branches of an `if`/`else` differ only
// in the value they return, throw, await, yield or assign to one target,
// `return cond ? a : b` says it once.
//
// AST-only: each branch must be one such statement, bare or alone in a block,
// where an empty statement does not count.
// An assignment needs the same target and the same operator, and a target that
// has to be evaluated, such as `f().a`, is not the same twice. An `else if`
// chain and a branch or condition that already holds a ternary would become
// nested ternaries, so they are left alone.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-ternary.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornPreferTernary struct{}

func (unicornPreferTernary) Name() string { return "unicorn/prefer-ternary" }
func (unicornPreferTernary) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindIfStatement}
}
func (unicornPreferTernary) Check(ctx *Context, node *shimast.Node) {
  statement := node.AsIfStatement()
  if statement.ElseStatement == nil || stripParens(statement.Expression).Kind == shimast.KindConditionalExpression {
    return
  }
  if parent := node.Parent; parent.Kind == shimast.KindIfStatement && parent.AsIfStatement().ElseStatement == node {
    return
  }
  then, otherwise := onlyStatementOf(statement.ThenStatement), onlyStatementOf(statement.ElseStatement)
  if then == nil || otherwise == nil || then.Kind != otherwise.Kind {
    return
  }
  switch then.Kind {
  case shimast.KindReturnStatement:
    if isTernaryBranch(then.Expression()) && isTernaryBranch(otherwise.Expression()) {
      ctx.Report(node, "Use a ternary instead of `if`/`else` whose branches differ only in the returned value.")
    }
  case shimast.KindThrowStatement:
    if isTernaryBranch(then.Expression()) && isTernaryBranch(otherwise.Expression()) {
      ctx.Report(node, "Use a ternary instead of `if`/`else` whose branches differ only in the thrown value.")
    }
  case shimast.KindExpressionStatement:
    left, right := stripParens(then.Expression()), stripParens(otherwise.Expression())
    if unicornWaitsAlike(left, right) {
      ctx.Report(node, "Use a ternary instead of `if`/`else` whose branches differ only in the awaited or yielded value.")
      return
    }
    if !isAssignmentExpression(left) || !isAssignmentExpression(right) {
      return
    }
    first, second := left.AsBinaryExpression(), right.AsBinaryExpression()
    if first.OperatorToken.Kind == second.OperatorToken.Kind && sameReferenceExpression(first.Left, second.Left) &&
      isTernaryBranch(first.Right) && isTernaryBranch(second.Right) {
      ctx.Report(node, "Use a ternary instead of `if`/`else` whose branches differ only in the assigned value.")
    }
  }
}

// unicornWaitsAlike reports whether both expressions are an `await`, or both a
// `yield` of the same kind, of a value that a ternary can hold.
func unicornWaitsAlike(left, right *shimast.Node) bool {
  if left.Kind != right.Kind {
    return false
  }
  switch left.Kind {
  case shimast.KindAwaitExpression:
    return isTernaryBranch(left.Expression()) && isTernaryBranch(right.Expression())
  case shimast.KindYieldExpression:
    first, second := left.AsYieldExpression(), right.AsYieldExpression()
    return (first.AsteriskToken == nil) == (second.AsteriskToken == nil) &&
      isTernaryBranch(first.Expression) && isTernaryBranch(second.Expression)
  }
  return false
}

// onlyStatementOf returns the branch itself, or the statement alone in its
// block, or nil when the block holds another number of statements. An empty
// statement in a block does nothing and does not count.
func onlyStatementOf(branch *shimast.Node) *shimast.Node {
  if branch.Kind != shimast.KindBlock {
    return branch
  }
  var only *shimast.Node
  for _, statement := range branch.Statements() {
    if statement.Kind == shimast.KindEmptyStatement {
      continue
    }
    if only != nil {
      return nil
    }
    only = statement
  }
  return only
}

// isTernaryBranch reports whether value exists and is not a ternary itself.
func isTernaryBranch(value *shimast.Node) bool {
  return value != nil && stripParens(value).Kind != shimast.KindConditionalExpression
}

func init() {
  Register(unicornPreferTernary{})
}
