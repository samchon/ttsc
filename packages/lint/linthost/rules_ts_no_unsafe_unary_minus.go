// typescript/no-unsafe-unary-minus: the unary `-` operator coerces its
// operand via `Number()` at runtime, so strings, booleans, and plain
// objects silently produce `NaN`, `0`, `-1`, or `-NaN` instead of a
// negated number. The rule restricts the operator to operands whose
// static type is number-like or bigint-like — the two shapes where the
// negation is a real arithmetic operation rather than a hidden
// coercion. typescript-eslint:
// https://typescript-eslint.io/rules/no-unsafe-unary-minus/
//
// Type-aware. `any` / `unknown` / `never` pass through to match the upstream
// `allowAny`-style defaults that keep generic helpers quiet.
package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

type noUnsafeUnaryMinus struct{}

func (noUnsafeUnaryMinus) Name() string { return "typescript/no-unsafe-unary-minus" }
func (noUnsafeUnaryMinus) NeedsTypeChecker() bool {
  return true
}
func (noUnsafeUnaryMinus) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindPrefixUnaryExpression}
}
func (noUnsafeUnaryMinus) Check(ctx *Context, node *shimast.Node) {
  expr := node.AsPrefixUnaryExpression()
  if expr.Operator != shimast.KindMinusToken {
    return
  }
  t := ctx.Checker.GetTypeAtLocation(expr.Operand)
  // The open types pass, which keeps the rule silent in generic helpers and at
  // untyped boundaries.
  if typeIsAlwaysOf(ctx.Checker, t, typeFlagsOpen|shimchecker.TypeFlagsNumberLike|shimchecker.TypeFlagsBigIntLike) {
    return
  }
  ctx.Report(node, "Unary `-` requires a number-like or bigint-like operand. Other shapes are silently coerced via `Number(x)` and almost always indicate a bug.")
}

func init() {
  Register(noUnsafeUnaryMinus{})
}
