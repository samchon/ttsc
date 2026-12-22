// noMagicNumbers reports a numeric literal that appears in a position
// other than the initializer of a `const` declaration. Magic numbers
// scattered through expressions make a reader pause: a literal `60`
// inside a multiplication says nothing about whether it stands for
// seconds, frames, or items-per-page, while the same number bound to a
// `const SECONDS_PER_MINUTE = 60` carries its meaning along with it.
//
// Conservative baseline:
//
//   - Three numbers are silently ignored — `0`, `1`, and `-1`. The
//     first two are pervasive in counters and identity-style code; the
//     third is the canonical "not-found" return from `indexOf` and
//     similar APIs. Flagging them produces nothing but noise.
//   - A numeric literal that is the initializer of a `const x = …`
//     declaration is the named binding the rule is asking for, so it
//     is not flagged.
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
  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type noMagicNumbers struct{}

func (noMagicNumbers) Name() string { return "no-magic-numbers" }
func (noMagicNumbers) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindNumericLiteral}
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
  if surface != node && surface.AsPrefixUnaryExpression().Operator == shimast.KindMinusToken {
    text = "-" + text
  }
  ctx.Report(surface, "No magic number: "+text+".")
}

// isIgnoredMagicLiteralText reports whether the literal text falls into
// the always-ignored set. A sign changes neither, so `-1` needs no entry.
func isIgnoredMagicLiteralText(text string) bool {
  switch text {
  case "0", "1":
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

// numberHasName reports whether the place of a number says what it means: the
// value of a `const` or an enum member, an array index, or the radix of
// `parseInt`, which the radix rule demands.
func numberHasName(number *shimast.Node) bool {
  parent := number.Parent
  if parent == nil {
    return false
  }
  if parent.Kind == shimast.KindEnumMember || isArrayIndexArgument(parent, number) {
    return true
  }
  if parent.Kind == shimast.KindCallExpression {
    call := parent.AsCallExpression()
    return call.Arguments != nil && len(call.Arguments.Nodes) > 1 && call.Arguments.Nodes[1] == number &&
      globalFunctionName(call.Expression, "Number") == "parseInt"
  }
  return isConstVariableInitializer(number)
}

// isConstVariableInitializer reports whether `value` is what a `const x = value`
// declaration binds, also behind parentheses and assertions such as `as const`.
// `let` and `var` are deliberately excluded — a `let x = 60` binding can be
// reassigned, so the number is still magic in the position it was
// written.
func isConstVariableInitializer(value *shimast.Node) bool {
  for parent := value.Parent; parent != nil; value, parent = parent, parent.Parent {
    switch parent.Kind {
    case shimast.KindParenthesizedExpression,
      shimast.KindAsExpression,
      shimast.KindSatisfiesExpression,
      shimast.KindTypeAssertionExpression:
      continue
    case shimast.KindVariableDeclaration:
      return parent.AsVariableDeclaration().Initializer == value && shimast.IsConst(parent)
    }
    return false
  }
  return false
}

// isArrayIndexArgument reports whether `literal` sits in the
// ArgumentExpression slot of a `target[literal]` ElementAccessExpression.
// ESLint calls this `ignoreArrayIndexes`; the rule's conservative
// baseline enables it because mixing numeric subscripts with renamed
// constants reads worse than the literal.
func isArrayIndexArgument(parent, literal *shimast.Node) bool {
  if parent == nil || parent.Kind != shimast.KindElementAccessExpression {
    return false
  }
  access := parent.AsElementAccessExpression()
  if access == nil {
    return false
  }
  return access.ArgumentExpression == literal
}

func init() {
  Register(noMagicNumbers{})
}
