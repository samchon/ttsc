// What the place of a value makes of it: a condition, a named number, an index.
// `traced_values.go` tells which value a name stands for.
package linthost

import (
  "strconv"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// isInBooleanContext walks up the parent chain to determine whether the
// expression's value is consumed as a boolean (test of an if/while/for/
// ternary, or operand of `!`).
func isInBooleanContext(node *shimast.Node) bool {
  parent := node.Parent
  for parent.Kind == shimast.KindParenthesizedExpression {
    parent = parent.Parent
  }
  switch parent.Kind {
  case shimast.KindIfStatement:
    return parent.AsIfStatement().Expression == skipParents(node)
  case shimast.KindWhileStatement:
    return parent.AsWhileStatement().Expression == skipParents(node)
  case shimast.KindDoStatement:
    return parent.AsDoStatement().Expression == skipParents(node)
  case shimast.KindForStatement:
    return parent.AsForStatement().Condition == skipParents(node)
  case shimast.KindConditionalExpression:
    return parent.AsConditionalExpression().Condition == skipParents(node)
  case shimast.KindPrefixUnaryExpression:
    return parent.AsPrefixUnaryExpression().Operator == shimast.KindExclamationToken
  }
  return false
}

// isBooleanCallArgument reports whether `node` is the first argument of a
// built-in `Boolean(...)` call or `new Boolean(...)`. A shadowed converter can
// observe the difference between a boolean argument and its original value.
func isBooleanCallArgument(ctx *Context, node *shimast.Node) bool {
  outer := skipParents(node)
  parent := outer.Parent
  if parent.Kind != shimast.KindCallExpression && parent.Kind != shimast.KindNewExpression {
    return false
  }
  arguments := parent.Arguments()
  return len(arguments) > 0 && arguments[0] == outer && readsBareGlobal(ctx, parent.Expression(), "Boolean")
}

// isUndefinedLike reports whether the value is `undefined`: left out, by its name
// or by `void`.
func isUndefinedLike(node *shimast.Node) bool {
  return node == nil || readsUndefined(node) || node.Kind == shimast.KindVoidExpression
}

// numberHasName reports whether the place of a number says what it means, also
// behind parentheses and assertions such as `as const`. `let` and `var` are
// deliberately excluded: such a binding can be reassigned, so the number is
// still magic in the position it was written.
func numberHasName(ctx *Context, number *shimast.Node) bool {
  value, parent := number, number.Parent
climb:
  for ; parent != nil; value, parent = parent, parent.Parent {
    switch parent.Kind {
    case shimast.KindParenthesizedExpression,
      shimast.KindAsExpression,
      shimast.KindSatisfiesExpression,
      shimast.KindTypeAssertionExpression,
      shimast.KindComputedPropertyName:
    default:
      break climb
    }
  }
  if parent == nil {
    return false
  }
  switch parent.Kind {
  case shimast.KindEnumMember, shimast.KindPropertyAssignment, shimast.KindJsxExpression:
    return true
  case shimast.KindVariableDeclaration:
    return parent.AsVariableDeclaration().Initializer == value && shimast.IsConst(parent)
  case shimast.KindBindingElement:
    return parent.AsBindingElement().PropertyName == value
  case shimast.KindMethodDeclaration, shimast.KindGetAccessor, shimast.KindSetAccessor:
    // The key of an object member. A number has no other place directly below.
    return parent.Parent != nil && parent.Parent.Kind == shimast.KindObjectLiteralExpression
  case shimast.KindBinaryExpression:
    return isAssignmentExpression(parent) && parent.AsBinaryExpression().Right == value &&
      identifierText(stripParens(parent.AsBinaryExpression().Left)) == "" &&
      !isDestructuringDefaultAssignment(parent)
  case shimast.KindElementAccessExpression:
    return parent.AsElementAccessExpression().ArgumentExpression == value && isArrayIndex(number)
  case shimast.KindCallExpression:
    call := parent.AsCallExpression()
    return call.Arguments != nil && len(call.Arguments.Nodes) > 1 && call.Arguments.Nodes[1] == value &&
      readsParseInt(ctx, call.Expression)
  }
  return false
}

// isArrayIndex reports whether a number can be the index of an array element:
// a whole number from 0 to 2^32 - 2. Any other key names a plain property.
// ESLint calls the exemption `ignoreArrayIndexes`; the rules enable it because
// mixing numeric subscripts with renamed constants reads worse than the
// literal.
func isArrayIndex(number *shimast.Node) bool {
  if isNegativeNumber(number) {
    return false
  }
  if number.Kind == shimast.KindPrefixUnaryExpression {
    number = number.AsPrefixUnaryExpression().Operand
  }
  index, err := strconv.ParseUint(strings.TrimSuffix(numericLiteralText(number), "n"), 10, 32)
  return err == nil && index < 1<<32-1
}
