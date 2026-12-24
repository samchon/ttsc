// unicorn/no-zero-fractions: numeric literals such as `1.0`, `1.`, and
// `.0` carry a redundant fractional component or a trailing dot whose
// only visual effect is to mislead the reader into thinking the value
// needs floating-point semantics.
//
// AST-only: visit `KindNumericLiteral` and read the raw source text via
// `nodeText`, so the parser-normalized `.Text` (which drops the trailing
// dot and zero-pad) doesn't mask the smell. A fraction is redundant when it
// is empty or ends in a zero, with or without an exponent: `1.`, `.0`,
// `1.0e5`, `1.50`, `1_0.0`.
//
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/no-zero-fractions.md
package linthost

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type unicornNoZeroFractions struct{}

func (unicornNoZeroFractions) Name() string { return "unicorn/no-zero-fractions" }
func (unicornNoZeroFractions) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindNumericLiteral}
}
func (unicornNoZeroFractions) Check(ctx *Context, node *shimast.Node) {
  _, fraction, ok := strings.Cut(strings.TrimSpace(nodeText(ctx.File, node)), ".")
  if !ok {
    return
  }
  if exponent := strings.IndexAny(fraction, "eE"); exponent >= 0 {
    fraction = fraction[:exponent]
  }
  if fraction == "" || strings.HasSuffix(fraction, "0") {
    ctx.Report(node, "Don't use a zero fraction, a trailing zero or a trailing dot in a number literal.")
  }
}

func init() {
  Register(unicornNoZeroFractions{})
}
