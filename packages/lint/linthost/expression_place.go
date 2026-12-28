package linthost

import (
  "slices"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// callOfFunction returns the call that has function as its callee, as in
// `(function () {})()`, or nil. Only parentheses may stand between the two.
func callOfFunction(function *shimast.Node) *shimast.Node {
  callee := skipParents(function)
  if call := callee.Parent; call != nil && call.Kind == shimast.KindCallExpression && call.Expression() == callee {
    return call
  }
  return nil
}

// needsParensAt reports whether an expression of the given precedence, written
// in the place of node, needs parentheses to stay the one operand that node is.
// A fix asks it before it puts a looser expression there. A place that a pair
// of delimiters or a statement bounds needs none.
func needsParensAt(node *shimast.Node, precedence shimast.OperatorPrecedence) bool {
  switch parent := node.Parent; parent.Kind {
  case shimast.KindBinaryExpression:
    own, isLeft := shimast.GetExpressionPrecedence(parent), parent.AsBinaryExpression().Left == node
    switch {
    case own == shimast.OperatorPrecedenceExponentiation && isLeft:
      // The grammar refuses a unary expression there.
      return precedence < shimast.OperatorPrecedenceUpdate
    case own == shimast.OperatorPrecedenceExponentiation || own == shimast.OperatorPrecedenceAssignment:
      return precedence < own
    case isLeft:
      return precedence < own
    }
    return precedence <= own
  case shimast.KindAsExpression, shimast.KindSatisfiesExpression:
    return precedence < shimast.OperatorPrecedenceRelational
  case shimast.KindPrefixUnaryExpression, shimast.KindTypeOfExpression, shimast.KindVoidExpression,
    shimast.KindDeleteExpression, shimast.KindAwaitExpression, shimast.KindTypeAssertionExpression:
    return precedence < shimast.OperatorPrecedenceUnary
  case shimast.KindPostfixUnaryExpression, shimast.KindExpressionWithTypeArguments:
    return precedence < shimast.OperatorPrecedenceLeftHandSide
  case shimast.KindPropertyAccessExpression, shimast.KindElementAccessExpression, shimast.KindCallExpression,
    shimast.KindNonNullExpression:
    return parent.Expression() == node && precedence < shimast.OperatorPrecedenceMember
  case shimast.KindTaggedTemplateExpression:
    return precedence < shimast.OperatorPrecedenceMember
  case shimast.KindNewExpression:
    return parent.Expression() == node && precedence < shimast.OperatorPrecedencePrimary
  case shimast.KindConditionalExpression:
    return parent.AsConditionalExpression().Condition == node && precedence <= shimast.OperatorPrecedenceConditional
  }
  return false
}

// statementGuard returns the `;` that statement needs before it when a fix
// makes it begin with a token that the one above, which has no semicolon, would
// take, such as `[` or `(`. It returns "" when none is needed.
func statementGuard(source string, statement *shimast.Node) string {
  if !statement.Parent.CanHaveStatements() {
    return ""
  }
  statements := statement.Parent.Statements()
  if index := slices.Index(statements, statement); index > 0 && lacksSemicolon(source, statements[index-1]) {
    return ";"
  }
  return ""
}
