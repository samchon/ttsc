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
  if numberHasName(ctx, surface) {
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

func init() {
  Register(noMagicNumbers{})
}
