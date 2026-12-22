package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

// forDirection: `for (var i = 10; i < 20; i--)` will never terminate.
// https://eslint.org/docs/latest/rules/for-direction
type forDirection struct{}

func (forDirection) Name() string           { return "for-direction" }
func (forDirection) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindForStatement} }
func (forDirection) Check(ctx *Context, node *shimast.Node) {
  loop := node.AsForStatement()
  if loop == nil || loop.Condition == nil || loop.Incrementor == nil {
    return
  }
  cond := stripParens(loop.Condition)
  if cond == nil || cond.Kind != shimast.KindBinaryExpression {
    return
  }
  bin := cond.AsBinaryExpression()
  if bin == nil || bin.OperatorToken == nil {
    return
  }
  // `i < limit` ends when its left side grows or its right side shrinks.
  leftDirection := 0
  switch bin.OperatorToken.Kind {
  case shimast.KindLessThanToken, shimast.KindLessThanEqualsToken:
    leftDirection = +1
  case shimast.KindGreaterThanToken, shimast.KindGreaterThanEqualsToken:
    leftDirection = -1
  default:
    return
  }
  // Either side may be the counter, as in `limit > i`.
  update := stripParens(loop.Incrementor)
  if updateDirection(update, identifierText(stripParens(bin.Left)))*leftDirection < 0 ||
    updateDirection(update, identifierText(stripParens(bin.Right)))*leftDirection > 0 {
    ctx.Report(loop.Incrementor, "The update clause in this loop moves the variable in the wrong direction.")
  }
}

// updateDirection returns the direction (+1 for incrementing, -1 for
// decrementing, 0 for unknown) that the incrementor expression moves the
// named counter variable. Only simple patterns are recognised: i++, i--,
// ++i, --i, i += N, and i -= N with a signed number N. The sign of a variable
// or computed step is unknown, so that returns 0.
func updateDirection(node *shimast.Node, counter string) int {
  if node == nil || counter == "" {
    return 0
  }
  switch node.Kind {
  case shimast.KindPostfixUnaryExpression:
    post := node.AsPostfixUnaryExpression()
    if post == nil || identifierText(post.Operand) != counter {
      return 0
    }
    switch post.Operator {
    case shimast.KindPlusPlusToken:
      return +1
    case shimast.KindMinusMinusToken:
      return -1
    }
  case shimast.KindPrefixUnaryExpression:
    pre := node.AsPrefixUnaryExpression()
    if pre == nil || identifierText(pre.Operand) != counter {
      return 0
    }
    switch pre.Operator {
    case shimast.KindPlusPlusToken:
      return +1
    case shimast.KindMinusMinusToken:
      return -1
    }
  case shimast.KindBinaryExpression:
    bin := node.AsBinaryExpression()
    if bin == nil || bin.OperatorToken == nil {
      return 0
    }
    if identifierText(bin.Left) != counter {
      return 0
    }
    direction := 0
    switch bin.OperatorToken.Kind {
    case shimast.KindPlusEqualsToken:
      direction = +1
    case shimast.KindMinusEqualsToken:
      direction = -1
    default:
      return 0
    }
    // A negated operand flips the step, so `i += -1` decrements.
    right := stripParens(bin.Right)
    if right != nil && right.Kind == shimast.KindPrefixUnaryExpression {
      prefix := right.AsPrefixUnaryExpression()
      switch prefix.Operator {
      case shimast.KindMinusToken:
        direction = -direction
      case shimast.KindPlusToken:
      default:
        return 0
      }
      right = stripParens(prefix.Operand)
    }
    if step := numericLiteralText(right); step == "" || step == "0" || step == "0n" {
      return 0
    }
    return direction
  }
  return 0
}

func init() {
  Register(forDirection{})
}
