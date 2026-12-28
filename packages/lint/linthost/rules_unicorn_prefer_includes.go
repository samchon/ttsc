// unicorn/prefer-includes: `arr.indexOf(x) !== -1` / `arr.indexOf(x) >= 0`
// (and the dual `=== -1` / `< 0`) are the pre-ES2016 idiom for membership
// testing. The intent is obvious only after the reader translates the
// magic number; `arr.includes(x)` says the same thing without the
// translation step. The rule applies to both arrays and strings — both
// expose `indexOf`, `lastIndexOf` and `includes`.
//
// AST-only. The rule reports a comparison of `<call>.indexOf(...)` or
// `<call>.lastIndexOf(...)` with `-1` or `0`. For symmetric operators (`===`,
// `!==`, `==`, `!=`) either operand may carry the call. For asymmetric operators
// (`<`, `>=`, `>`) only the canonical orientation `indexOf(x) <op> <literal>`
// is recognized; the swapped form (`0 < indexOf(x)`) has different
// semantics (e.g. "found at index >= 1") and is intentionally NOT
// rewritten to `includes`. `_.indexOf(list, x)` takes the list as an argument, so
// lodash and calls of more than two arguments pass.
//
// It also reports `arr.some(x => x === value)`, whose callback only compares the
// element with one value, by the test of `unicorn/prefer-array-index-of`.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-includes.md
package linthost

import (
  "strconv"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type unicornPreferIncludes struct{}

func (unicornPreferIncludes) Name() string { return "unicorn/prefer-includes" }
func (unicornPreferIncludes) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindBinaryExpression, shimast.KindCallExpression}
}
func (unicornPreferIncludes) Check(ctx *Context, node *shimast.Node) {
  if node.Kind == shimast.KindCallExpression {
    if _, method, ok := propertyAccessParts(node.Expression()); ok && method == "some" && unicornSearchesForOneValue(ctx, node) {
      ctx.Report(node, "Prefer `Array#includes()` over `Array#some(x => x === value)`.")
    }
    return
  }
  comparison := node.AsBinaryExpression()
  left, right, operator := stripParens(comparison.Left), stripParens(comparison.Right), comparison.OperatorToken.Kind
  found := unicornReadsAnIndexOf(left) && unicornAsksWhetherFound(operator, right)
  if !found {
    // Equality is symmetric. Swapping `indexOf(x) < 0` to `0 < indexOf(x)`
    // changes the meaning ("found at index >= 1") and must not be rewritten.
    switch operator {
    case shimast.KindEqualsEqualsEqualsToken,
      shimast.KindExclamationEqualsEqualsToken,
      shimast.KindEqualsEqualsToken,
      shimast.KindExclamationEqualsToken:
      found = unicornReadsAnIndexOf(right) && unicornAsksWhetherFound(operator, left)
    }
  }
  if found {
    ctx.Report(node, "Prefer `Array#includes()` / `String#includes()` over `indexOf` comparisons.")
  }
}

// unicornReadsAnIndexOf reports whether node is `x.indexOf(…)` or
// `x.lastIndexOf(…)` of an array or a string.
func unicornReadsAnIndexOf(node *shimast.Node) bool {
  if node.Kind != shimast.KindCallExpression || len(node.Arguments()) > 2 {
    return false
  }
  receiver, method, ok := propertyAccessParts(node.Expression())
  if !ok || method != "indexOf" && method != "lastIndexOf" {
    return false
  }
  return !unicornNamesLodash(receiver)
}

// unicornNamesLodash reports whether node is lodash by its usual names.
func unicornNamesLodash(node *shimast.Node) bool {
  switch identifierText(stripParens(node)) {
  case "_", "lodash", "underscore":
    return true
  }
  return false
}

// unicornAsksWhetherFound reports whether comparing an index by operator with
// value only asks if the search found something: `=== -1`, `!== -1`, `== -1`,
// `!= -1`, `> -1`, `>= 0` or `< 0`.
func unicornAsksWhetherFound(operator shimast.Kind, value *shimast.Node) bool {
  switch operator {
  case shimast.KindEqualsEqualsEqualsToken,
    shimast.KindExclamationEqualsEqualsToken,
    shimast.KindEqualsEqualsToken,
    shimast.KindExclamationEqualsToken,
    shimast.KindGreaterThanToken:
    return unicornPreferIncludesIsNegativeOne(value)
  case shimast.KindGreaterThanEqualsToken, shimast.KindLessThanToken:
    return unicornPreferIncludesIsZero(value)
  }
  return false
}

func unicornPreferIncludesIsNegativeOne(node *shimast.Node) bool {
  number, ok := unicornNegativeInteger(node)
  return ok && number == 1
}

// unicornNegativeInteger returns N when node is the literal `-N` of a negative
// integer.
func unicornNegativeInteger(node *shimast.Node) (int, bool) {
  node = stripParens(node)
  if node == nil || node.Kind != shimast.KindPrefixUnaryExpression {
    return 0, false
  }
  prefix := node.AsPrefixUnaryExpression()
  if operand := stripParens(prefix.Operand); prefix.Operator == shimast.KindMinusToken &&
    operand.Kind == shimast.KindNumericLiteral && unicornPreferAtIsPositiveInteger(numericLiteralText(operand)) {
    number, err := strconv.Atoi(numericLiteralText(operand))
    return number, err == nil
  }
  return 0, false
}

func unicornPreferIncludesIsZero(node *shimast.Node) bool {
  node = stripParens(node)
  if node == nil || node.Kind != shimast.KindNumericLiteral {
    return false
  }
  return numericLiteralText(node) == "0"
}

func init() {
  Register(unicornPreferIncludes{})
}
