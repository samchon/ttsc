// noMagicNumbers reports a numeric literal in a place that does not name
// it. Magic numbers scattered through expressions make a reader pause: a
// literal `60` inside a multiplication says nothing about whether it
// stands for seconds, frames, or items-per-page, while the same number
// bound to a `const SECONDS_PER_MINUTE = 60` carries its meaning along
// with it.
//
// These places and values pass:
//
//   - Three numbers are silently ignored — `0`, `1`, and `-1`. The
//     first two are pervasive in counters and identity-style code; the
//     third is the canonical "not-found" return from `indexOf` and
//     similar APIs. Flagging them produces nothing but noise.
//   - A numeric literal that is the initializer of a `const x = …`
//     declaration is the named binding the rule is asking for, so it
//     is not flagged. ESLint accepts `let` and `var` too.
//   - The value of an object property, of a member assignment such as
//     `a.timeout = 500`, or of a JSX attribute has the name of its
//     property.
//   - A numeric literal that is the index of a `KindElementAccessExpression`
//     (`arr[0]`, `tuple[3]`) is treated as an array index and ignored;
//     ESLint's `ignoreArrayIndexes` option is on by default here.
//   - A numeric literal that initializes an `enum` member is the
//     binding's value, not a magic number — enums exist precisely to
//     give numeric values names, so the value position is the point of
//     the construct.
//   - The radix of `parseInt(text, 16)` is ignored, because the `radix` rule
//     demands it. In every position a sign belongs to its number.
//
// https://eslint.org/docs/latest/rules/no-magic-numbers
package linthost

import (
  "strconv"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type noMagicNumbers struct{}

func (noMagicNumbers) Name() string { return "no-magic-numbers" }
func (noMagicNumbers) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindNumericLiteral, shimast.KindBigIntLiteral}
}
func (noMagicNumbers) Check(ctx *Context, node *shimast.Node) {
  if node == nil {
    return
  }
  text := numericLiteralText(node)
  if isIgnoredMagicLiteralText(text) {
    return
  }
  surface := signedNumber(node)
  if numberHasName(surface) {
    return
  }
  if isNegativeNumber(surface) {
    text = "-" + text
  }
  ctx.Report(surface, "No magic number: "+text+".")
}

// isIgnoredMagicLiteralText reports whether the literal text falls into
// the always-ignored set. A sign changes neither, so `-1` needs no entry.
func isIgnoredMagicLiteralText(text string) bool {
  switch text {
  case "0", "1", "0n", "1n":
    return true
  }
  return false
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

// numberHasName reports whether the place of a number says what it means, also
// behind parentheses and assertions such as `as const`. `let` and `var` are
// deliberately excluded: such a binding can be reassigned, so the number is
// still magic in the position it was written.
func numberHasName(number *shimast.Node) bool {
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
      globalFunctionName(call.Expression, "Number") == "parseInt"
  }
  return false
}

// isArrayIndex reports whether a number can be the index of an array element:
// a whole number from 0 to 2^32 - 2. Any other key names a plain property.
// ESLint calls the exemption `ignoreArrayIndexes`; the rule enables it because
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

func init() {
  Register(noMagicNumbers{})
}
