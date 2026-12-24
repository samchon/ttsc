// unicorn/explicit-length-check: `.length` (or `.size`) coerced to
// boolean (`if (xs.length) …`) reads as "is the array truthy" rather
// than "does the array have elements". A reader has to know that
// `.length` is a number and that `0` is the only falsy value to
// reconstruct the intent. Explicit comparisons (`xs.length > 0`,
// `xs.length === 0`) put the predicate on the page. The rule fires
// when a `.length`/`.size` property access sits in a boolean context.
//
// AST-only: visit `KindPropertyAccessExpression`, accept when the
// property name is `length` or `size`, and check whether the node is the
// test of an `if`/`while`/`for`/conditional, the operand of `!` or the
// argument of `Boolean()`, itself or through a `&&`/`||` chain. A side of
// `&&` counts anywhere, because only its truth decides what the chain gives.
// `text.length || 80` gives the number itself, so it passes. So do `this.length`,
// which the class defines, and a length beside its own check, as in
// `xs.length > 0 && xs.length`.
//
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/explicit-length-check.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornExplicitLengthCheck struct{}

func (unicornExplicitLengthCheck) Name() string { return "unicorn/explicit-length-check" }
func (unicornExplicitLengthCheck) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindPropertyAccessExpression}
}
func (unicornExplicitLengthCheck) Check(ctx *Context, node *shimast.Node) {
  switch identifierText(node.Name()) {
  case "length", "size":
  default:
    return
  }
  if stripParens(node.Expression()).Kind == shimast.KindThisKeyword {
    return
  }
  if outer := skipParents(node); unicornConjunction(outer.Parent) != nil {
    if unicornLengthIsCheckedBeside(node, outer) {
      return
    }
  } else if chain := unicornLogicalChainAround(node); !isInBooleanContext(chain) && !isBooleanCallArgument(ctx, chain) {
    return
  }
  ctx.Report(node, "Use an explicit comparison (`.length > 0` or `.length === 0`) instead of truthy coercion.")
}

// unicornConjunction returns node as a `&&` expression, or nil.
func unicornConjunction(node *shimast.Node) *shimast.BinaryExpression {
  if node == nil || node.Kind != shimast.KindBinaryExpression {
    return nil
  }
  if expression := node.AsBinaryExpression(); expression.OperatorToken.Kind == shimast.KindAmpersandAmpersandToken {
    return expression
  }
  return nil
}

// unicornLengthIsCheckedBeside reports whether another operand of the `&&` chain
// around length says that it is not zero. Then its truth is no second check, and
// the chain gives the number. operand is length with its parentheses.
func unicornLengthIsCheckedBeside(length, operand *shimast.Node) bool {
  for ; unicornConjunction(operand.Parent) != nil; operand = skipParents(operand.Parent) {
    chain := unicornConjunction(operand.Parent)
    beside := chain.Left
    if beside == operand {
      beside = chain.Right
    }
    if unicornConjunctsCheckLength(beside, length) {
      return true
    }
  }
  return false
}

// unicornConjunctsCheckLength reports whether one of the operands that `&&` joins
// in node compares length with zero.
func unicornConjunctsCheckLength(node, length *shimast.Node) bool {
  node = stripParens(node)
  if chain := unicornConjunction(node); chain != nil {
    return unicornConjunctsCheckLength(chain.Left, length) || unicornConjunctsCheckLength(chain.Right, length)
  }
  if node.Kind != shimast.KindBinaryExpression {
    return false
  }
  comparison := node.AsBinaryExpression()
  value, limit, operator := comparison.Left, stripParens(comparison.Right), comparison.OperatorToken.Kind
  if limit.Kind != shimast.KindNumericLiteral {
    value, limit, operator = limit, stripParens(comparison.Left), preferIncludesFlipOperator(operator)
  }
  if limit.Kind != shimast.KindNumericLiteral {
    return false
  }
  switch operator {
  case shimast.KindGreaterThanToken, shimast.KindExclamationEqualsEqualsToken, shimast.KindExclamationEqualsToken:
    return numericLiteralText(limit) == "0" && sameReferenceExpression(value, length)
  case shimast.KindGreaterThanEqualsToken:
    return numericLiteralText(limit) == "1" && sameReferenceExpression(value, length)
  }
  return false
}

func init() {
  Register(unicornExplicitLengthCheck{})
}
