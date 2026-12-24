// unicorn/no-useless-length-check reports a length check beside a call that
// answers an empty array alike: `a.length > 0 && a.some(f)` and
// `a.length === 0 || a.every(f)`, in either order and in longer conditions.
// The rule also reports a check before `a.forEach(f)`, whose result differs
// (false and undefined), so only where nothing reads more than its truth.
//
// AST-only: both sides must read one reference without an optional step. The
// rule does not prove that the value is an array.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/no-useless-length-check.md
package linthost

import (
  "fmt"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type unicornNoUselessLengthCheck struct{}

func (unicornNoUselessLengthCheck) Name() string { return "unicorn/no-useless-length-check" }
func (unicornNoUselessLengthCheck) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindBinaryExpression}
}
func (unicornNoUselessLengthCheck) Check(ctx *Context, node *shimast.Node) {
  operator := node.AsBinaryExpression().OperatorToken.Kind
  if operator != shimast.KindAmpersandAmpersandToken && operator != shimast.KindBarBarToken {
    return
  }
  // The outermost expression of a chain answers for all of its operands.
  parent := node.Parent
  for parent != nil && parent.Kind == shimast.KindParenthesizedExpression {
    parent = parent.Parent
  }
  if parent != nil && parent.Kind == shimast.KindBinaryExpression &&
    parent.AsBinaryExpression().OperatorToken.Kind == operator {
    return
  }
  operands := unicornLogicalOperands(node, operator, nil)
  for index, operand := range operands {
    array := unicornLengthCheckedArray(operand, operator)
    if array == nil {
      continue
    }
    method := ""
    if index+1 < len(operands) {
      method = unicornIterationOf(operands[index+1], array)
    }
    if !unicornIterationCoversCheck(method, operator) &&
      !(method == "forEach" && operator == shimast.KindAmpersandAmpersandToken &&
        (unicornExpressionHasBooleanConsumer(node) || isStatementExpression(node))) {
      if index == 0 {
        continue
      }
      method = unicornIterationOf(operands[index-1], array)
      if !unicornIterationCoversCheck(method, operator) {
        continue
      }
    }
    ctx.Report(operand, fmt.Sprintf("Useless `.length` check — `%s` already handles empty arrays correctly.", method))
  }
}

// unicornLogicalOperands appends the operands of a chain of one logical
// operator to operands, from left to right and without their parentheses.
func unicornLogicalOperands(node *shimast.Node, operator shimast.Kind, operands []*shimast.Node) []*shimast.Node {
  node = stripParens(node)
  if node.Kind == shimast.KindBinaryExpression {
    if expression := node.AsBinaryExpression(); expression.OperatorToken.Kind == operator {
      operands = unicornLogicalOperands(expression.Left, operator, operands)
      return unicornLogicalOperands(expression.Right, operator, operands)
    }
  }
  return append(operands, node)
}

// unicornLengthCheckedArray returns the array whose length node compares with
// zero: against emptiness beside `&&`, for emptiness beside `||`. It returns
// nil for anything else, and for a length read through an optional step.
func unicornLengthCheckedArray(node *shimast.Node, operator shimast.Kind) *shimast.Node {
  if node.Kind != shimast.KindBinaryExpression {
    return nil
  }
  comparison := node.AsBinaryExpression()
  left, right := stripParens(comparison.Left), stripParens(comparison.Right)
  switch comparison.OperatorToken.Kind {
  case shimast.KindGreaterThanToken:
    if operator != shimast.KindAmpersandAmpersandToken {
      return nil
    }
  case shimast.KindExclamationEqualsEqualsToken, shimast.KindExclamationEqualsToken:
    if operator != shimast.KindAmpersandAmpersandToken {
      return nil
    }
    if left.Kind == shimast.KindNumericLiteral {
      left, right = right, left
    }
  case shimast.KindEqualsEqualsEqualsToken, shimast.KindEqualsEqualsToken:
    if operator != shimast.KindBarBarToken {
      return nil
    }
    if left.Kind == shimast.KindNumericLiteral {
      left, right = right, left
    }
  default:
    return nil
  }
  if right.Kind != shimast.KindNumericLiteral || numericLiteralText(right) != "0" ||
    left.Kind != shimast.KindPropertyAccessExpression || containsOptionalChain(left) {
    return nil
  }
  access := left.AsPropertyAccessExpression()
  if identifierText(access.Name()) != "length" {
    return nil
  }
  return access.Expression
}

// unicornIterationOf returns the name of the method node calls on array, or ""
// when node is no such call or takes an optional step.
func unicornIterationOf(node, array *shimast.Node) string {
  if node.Kind != shimast.KindCallExpression || containsOptionalChain(node) {
    return ""
  }
  callee := stripParens(node.AsCallExpression().Expression)
  if callee.Kind != shimast.KindPropertyAccessExpression {
    return ""
  }
  access := callee.AsPropertyAccessExpression()
  if !sameReferenceExpression(access.Expression, array) {
    return ""
  }
  return identifierText(access.Name())
}

// unicornIterationCoversCheck reports whether method answers an empty array as
// the length check beside operator does.
func unicornIterationCoversCheck(method string, operator shimast.Kind) bool {
  if operator == shimast.KindBarBarToken {
    return method == "every"
  }
  return method == "some"
}

func init() {
  Register(unicornNoUselessLengthCheck{})
}
