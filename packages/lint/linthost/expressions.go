// What wraps an expression without changing its value, what its operator does,
// and which plain value it spells.
package linthost

import (
  "slices"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// stripParens descends through ParenthesizedExpression nodes and returns
// the first non-parenthesized child. ESLint rules typically operate on
// the canonical form.
func stripParens(node *shimast.Node) *shimast.Node {
  for node != nil && node.Kind == shimast.KindParenthesizedExpression {
    node = node.AsParenthesizedExpression().Expression
  }
  return node
}

// skipParents walks up through any wrapping ParenthesizedExpression nodes and
// returns the outermost parenthesized wrapper. This is the inverse of
// stripParens: where stripParens descends into the canonical inner expression,
// skipParents climbs up to the outermost paren so that structural parent
// comparisons (e.g. "is this expression the test of an if?") resolve against
// the node the parser actually attached as a child, not the inner form.
func skipParents(node *shimast.Node) *shimast.Node {
  for node != nil && node.Parent != nil && node.Parent.Kind == shimast.KindParenthesizedExpression {
    node = node.Parent
  }
  return node
}

// unwrapReferenceExpression removes syntax that has no runtime evaluation of
// its own. Keep this list explicit: optional chains, calls, and instantiation
// expressions are not harmless wrappers and must remain visible to callers.
func unwrapReferenceExpression(node *shimast.Node) *shimast.Node {
  for node != nil {
    switch node.Kind {
    case shimast.KindParenthesizedExpression,
      shimast.KindAsExpression,
      shimast.KindSatisfiesExpression,
      shimast.KindNonNullExpression,
      shimast.KindTypeAssertionExpression:
      node = node.Expression()
    default:
      return node
    }
  }
  return nil
}

// outsideWrappers climbs the parentheses and type assertions around node, which
// unwrapReferenceExpression removes. It returns the outermost of them, or node,
// with its parent.
func outsideWrappers(node *shimast.Node) (*shimast.Node, *shimast.Node) {
  child, parent := node, node.Parent
  for parent != nil && unwrapReferenceExpression(parent) != parent {
    child, parent = parent, parent.Parent
  }
  return child, parent
}

// isAssignmentExpression reports whether node assigns, with any operator.
func isAssignmentExpression(node *shimast.Node) bool {
  return node != nil && node.Kind == shimast.KindBinaryExpression &&
    isAssignmentOperator(node.AsBinaryExpression().OperatorToken.Kind)
}

// isAssignmentOperator reports whether kind writes to its left operand.
func isAssignmentOperator(kind shimast.Kind) bool {
  switch kind {
  case shimast.KindEqualsToken,
    shimast.KindPlusEqualsToken,
    shimast.KindMinusEqualsToken,
    shimast.KindAsteriskEqualsToken,
    shimast.KindAsteriskAsteriskEqualsToken,
    shimast.KindSlashEqualsToken,
    shimast.KindPercentEqualsToken,
    shimast.KindLessThanLessThanEqualsToken,
    shimast.KindGreaterThanGreaterThanEqualsToken,
    shimast.KindGreaterThanGreaterThanGreaterThanEqualsToken,
    shimast.KindAmpersandEqualsToken,
    shimast.KindBarEqualsToken,
    shimast.KindCaretEqualsToken,
    shimast.KindAmpersandAmpersandEqualsToken,
    shimast.KindBarBarEqualsToken,
    shimast.KindQuestionQuestionEqualsToken:
    return true
  }
  return false
}

// isLogicalOperator reports whether kind is `&&`, `||` or `??`, which give one of
// their operands as it is.
func isLogicalOperator(kind shimast.Kind) bool {
  switch kind {
  case shimast.KindAmpersandAmpersandToken, shimast.KindBarBarToken, shimast.KindQuestionQuestionToken:
    return true
  }
  return false
}

// isShortCircuitOperator reports whether the left side of the operator may keep
// the right side from running, also as an assignment.
func isShortCircuitOperator(kind shimast.Kind) bool {
  switch kind {
  case shimast.KindAmpersandAmpersandEqualsToken, shimast.KindBarBarEqualsToken, shimast.KindQuestionQuestionEqualsToken:
    return true
  }
  return isLogicalOperator(kind)
}

// isCalculatingOperator reports whether kind makes a value of its own from both
// operands. The logical operators, the comma and the assignments hand one on.
func isCalculatingOperator(kind shimast.Kind) bool {
  return kind != shimast.KindCommaToken && !isLogicalOperator(kind) && !isAssignmentOperator(kind)
}

// isUpdateOperator reports whether kind is `++` or `--`.
func isUpdateOperator(kind shimast.Kind) bool {
  return kind == shimast.KindPlusPlusToken || kind == shimast.KindMinusMinusToken
}

// updateOperand returns what `x++`, `x--`, `++x` or `--x` writes to, and nil for
// any other node.
func updateOperand(node *shimast.Node) *shimast.Node {
  switch node.Kind {
  case shimast.KindPrefixUnaryExpression:
    if expression := node.AsPrefixUnaryExpression(); isUpdateOperator(expression.Operator) {
      return expression.Operand
    }
  case shimast.KindPostfixUnaryExpression:
    return node.AsPostfixUnaryExpression().Operand
  }
  return nil
}

// isCounterIncrement reports whether node adds one to the identifier named
// counter: `i++`, `++i`, `i += 1` or `i = i + 1`.
func isCounterIncrement(node *shimast.Node, counter string) bool {
  isCounter := func(operand *shimast.Node) bool { return identifierText(stripParens(operand)) == counter }
  isOne := func(operand *shimast.Node) bool { return numericLiteralText(stripParens(operand)) == "1" }
  node = stripParens(node)
  switch node.Kind {
  case shimast.KindBinaryExpression:
    binary := node.AsBinaryExpression()
    if !isCounter(binary.Left) {
      return false
    }
    switch binary.OperatorToken.Kind {
    case shimast.KindPlusEqualsToken:
      return isOne(binary.Right)
    case shimast.KindEqualsToken:
      value := stripParens(binary.Right)
      if value.Kind != shimast.KindBinaryExpression {
        return false
      }
      sum := value.AsBinaryExpression()
      return sum.OperatorToken.Kind == shimast.KindPlusToken &&
        (isCounter(sum.Left) && isOne(sum.Right) || isOne(sum.Left) && isCounter(sum.Right))
    }
  case shimast.KindPostfixUnaryExpression:
    post := node.AsPostfixUnaryExpression()
    return post.Operator == shimast.KindPlusPlusToken && isCounter(post.Operand)
  case shimast.KindPrefixUnaryExpression:
    pre := node.AsPrefixUnaryExpression()
    return pre.Operator == shimast.KindPlusPlusToken && isCounter(pre.Operand)
  }
  return false
}

// isComparisonOperator reports whether kind is one of the eight standard
// comparison operators: ==, ===, !=, !==, <, >, <=, >=. Rules whose upstream
// operator set spans both equality and ordering (no-self-compare, use-isnan,
// no-compare-neg-zero, yoda) gate on this one.
func isComparisonOperator(kind shimast.Kind) bool {
  switch kind {
  case
    shimast.KindEqualsEqualsToken,
    shimast.KindEqualsEqualsEqualsToken,
    shimast.KindExclamationEqualsToken,
    shimast.KindExclamationEqualsEqualsToken,
    shimast.KindLessThanToken,
    shimast.KindGreaterThanToken,
    shimast.KindLessThanEqualsToken,
    shimast.KindGreaterThanEqualsToken:
    return true
  }
  return false
}

// isEqualityOperator reports whether kind is one of the four equality
// operators: ==, ===, !=, !==. It is the sameness-testing half of
// isComparisonOperator, for the rules whose upstream operator set stops at
// equality (valid-typeof, security/detect-possible-timing-attacks): the four
// relational operators order their operands instead of testing them for
// identity.
func isEqualityOperator(kind shimast.Kind) bool {
  switch kind {
  case
    shimast.KindEqualsEqualsToken,
    shimast.KindEqualsEqualsEqualsToken,
    shimast.KindExclamationEqualsToken,
    shimast.KindExclamationEqualsEqualsToken:
    return true
  }
  return false
}

// flippedComparison returns the operator that has the same boolean meaning when
// the operands are swapped. `a < b` flipped is `b > a`, `a >= b` flipped is
// `b <= a`, and equality operators are symmetric so they are returned unchanged.
func flippedComparison(kind shimast.Kind) shimast.Kind {
  switch kind {
  case shimast.KindLessThanToken:
    return shimast.KindGreaterThanToken
  case shimast.KindLessThanEqualsToken:
    return shimast.KindGreaterThanEqualsToken
  case shimast.KindGreaterThanToken:
    return shimast.KindLessThanToken
  case shimast.KindGreaterThanEqualsToken:
    return shimast.KindLessThanEqualsToken
  }
  return kind
}

// signedNumber returns the numeric literal together with its sign. TypeScript
// reads `-5` as an operator over `5`, while a reader sees one number.
func signedNumber(literal *shimast.Node) *shimast.Node {
  if parent := literal.Parent; parent != nil && parent.Kind == shimast.KindPrefixUnaryExpression {
    switch parent.AsPrefixUnaryExpression().Operator {
    case shimast.KindMinusToken, shimast.KindPlusToken:
      return parent
    }
  }
  return literal
}

// isNegativeNumber reports whether a number that signedNumber returned has a
// minus sign.
func isNegativeNumber(number *shimast.Node) bool {
  return number.Kind == shimast.KindPrefixUnaryExpression &&
    number.AsPrefixUnaryExpression().Operator == shimast.KindMinusToken
}

// unsignedOperand returns the operand of a unary expression with one of the
// operators, and every other node itself.
func unsignedOperand(node *shimast.Node, operators ...shimast.Kind) *shimast.Node {
  if node.Kind == shimast.KindPrefixUnaryExpression {
    if prefix := node.AsPrefixUnaryExpression(); slices.Contains(operators, prefix.Operator) {
      return stripParens(prefix.Operand)
    }
  }
  return node
}

// isNullLiteral reports whether node spells `null`.
func isNullLiteral(node *shimast.Node) bool {
  node = stripParens(node)
  return node != nil && node.Kind == shimast.KindNullKeyword
}

// isNullOrUndefined reports whether node spells `null`, `undefined` or a `void`
// expression.
func isNullOrUndefined(node *shimast.Node) bool {
  node = stripParens(node)
  return isNullLiteral(node) || readsUndefined(node) || node != nil && node.Kind == shimast.KindVoidExpression
}

// objectLiteralIsEmpty reports whether node is the literal `{}` (no
// properties, no shorthand assignments, no spreads).
func objectLiteralIsEmpty(node *shimast.Node) bool {
  return node != nil && node.Kind == shimast.KindObjectLiteralExpression && len(node.Properties()) == 0
}
