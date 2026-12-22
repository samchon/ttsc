// typescript/no-magic-numbers: TS-aware extension of the core
// `no-magic-numbers` rule. Numeric literals that appear inline in
// expressions tend to be unexplained constants — `if (count > 86400)`
// is opaque, `if (count > SECONDS_PER_DAY)` is not. The rule asks the
// author to lift those values into a named constant or enum.
// typescript-eslint:
// https://typescript-eslint.io/rules/no-magic-numbers/
//
// AST-only. The trigger is a `KindNumericLiteral` (or a numeric literal
// wrapped in a unary `+` / `-`). The TS variant differs from the core
// rule in one detail that this implementation enforces: numeric literals in
// type positions are skipped. A literal that
// appears inside a `KindLiteralType` (e.g. `type N = 5`) is a type, not
// a runtime constant, and the rule's concern is runtime magic numbers.
// The well-known unit values `-1`, `0`, and `1` pass through because
// they almost always carry intrinsic meaning (sentinel, identity,
// step) and treating them as magic produces only noise.
package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type tsNoMagicNumbers struct{}

func (tsNoMagicNumbers) Name() string { return "typescript/no-magic-numbers" }
func (tsNoMagicNumbers) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindNumericLiteral, shimast.KindBigIntLiteral}
}
func (tsNoMagicNumbers) Check(ctx *Context, node *shimast.Node) {
  // Identify the surface node that represents the numeric value:
  // either the literal itself or the wrapping `+lit` / `-lit` unary.
  surface := signedNumber(node)
  // A literal type (`type N = 5`, `A<10>`) is not a runtime constant — the
  // rule's concern is unexplained runtime values.
  if surface.Parent.Kind == shimast.KindLiteralType {
    return
  }
  // `const OK = 200` and `enum S { OK = 200 }` are themselves the named
  // constant the rule is asking for; flagging the `200` would push authors to
  // double-wrap it. The core rule exempts the same places, properties
  // among them.
  if numberHasName(ctx, surface) {
    return
  }
  // Whitelisted unit values: -1 / 0 / 1 carry intrinsic meaning (not
  // found, identity, step) in almost every codebase. Treating them as
  // magic produces only noise.
  if isWellKnownUnitNumber(ctx.File, surface) {
    return
  }
  ctx.Report(surface, "No magic number: extract into a named constant or enum member.")
}

// isWellKnownUnitNumber reports whether `surface` is the literal `0`,
// `1`, or `-1`, or its BigInt. The match is on source text to keep handling of `0.0`
// vs `0` and `1e0` vs `1` consistent with what the author actually
// wrote — only the bare textual form is whitelisted.
func isWellKnownUnitNumber(file *shimast.SourceFile, surface *shimast.Node) bool {
  text := nodeText(file, surface)
  switch text {
  case "0", "1", "-1", "0n", "1n", "-1n":
    return true
  }
  return false
}

func init() {
  Register(tsNoMagicNumbers{})
}
