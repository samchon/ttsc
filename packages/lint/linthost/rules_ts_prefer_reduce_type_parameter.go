// typescript/prefer-reduce-type-parameter: when `arr.reduce(cb, init)`
// is called with an `as`-asserted initial value, fix the accumulator
// type at the call site via `arr.reduce<T>(cb, init)` instead. The
// type-parameter form binds the accumulator before the callback infers
// its parameter types from the seed, so the callback sees the intended
// type instead of the seed's widened literal shape. typescript-eslint:
// https://typescript-eslint.io/rules/prefer-reduce-type-parameter/
//
// Type-aware. Without a Checker the rule cannot prove the receiver of
// `.reduce` is an array or tuple — user types named `reduce` are
// common (`Map#reduce`, custom accumulators, etc.) and assertion-on-
// initial-value is occasionally idiomatic there. The receiver must be
// a provable array or tuple; `any`, `unknown`, `never` and a type
// parameter without a constraint pass through to keep generic helpers
// quiet.
package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type preferReduceTypeParameter struct{}

func (preferReduceTypeParameter) Name() string {
  return "typescript/prefer-reduce-type-parameter"
}
func (preferReduceTypeParameter) NeedsTypeChecker() bool {
  return true
}
func (preferReduceTypeParameter) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (preferReduceTypeParameter) Check(ctx *Context, node *shimast.Node) {
  if ctx.Checker == nil {
    return
  }
  call := node.AsCallExpression()
  if call == nil || call.Expression == nil {
    return
  }
  // `arr.reduce<T>(...)` already pins the accumulator at the call
  // site — the rule has nothing left to suggest.
  if call.TypeArguments != nil && len(call.TypeArguments.Nodes) > 0 {
    return
  }
  // The call must be `<receiver>.reduce(callback, initial)` — the
  // two-argument form whose seed is the accumulator. The single-
  // argument `arr.reduce(cb)` shape has no seed to assert against.
  if call.Arguments == nil || len(call.Arguments.Nodes) != 2 {
    return
  }
  receiver, method, ok := promisePropertyAccessParts(call.Expression)
  if !ok || method != "reduce" {
    return
  }
  initial := stripParens(call.Arguments.Nodes[1])
  if initial == nil {
    return
  }
  // The initial value must carry an explicit type assertion that the
  // rule can hoist into the call's type parameter list. Both the
  // canonical `init as T` form and the legacy `<T>init` form qualify.
  if initial.Kind != shimast.KindAsExpression && initial.Kind != shimast.KindTypeAssertionExpression {
    return
  }
  if receiver == nil {
    return
  }
  // `reduce<const>` is no type argument.
  asserted := initial.Type()
  if asserted == nil || isConstTypeReference(asserted) {
    return
  }
  if !noForInArrayIsArrayLike(ctx.Checker, ctx.Checker.GetTypeAtLocation(receiver)) {
    return
  }
  // `reduce<T>(cb, seed)` checks what the assertion only claims, so a seed
  // that is no T yet, such as `{} as Settings`, needs the assertion.
  seedType := ctx.Checker.GetTypeAtLocation(initial.Expression())
  assertedType := ctx.Checker.GetTypeFromTypeNode(asserted)
  if seedType == nil || assertedType == nil || !ctx.Checker.IsTypeAssignableTo(seedType, assertedType) {
    return
  }
  ctx.Report(initial, preferReduceMessage)
}

const preferReduceMessage = "Pass the accumulator type to `reduce` as a type parameter — `arr.reduce<T>(cb, init)` — instead of asserting on the initial value."

func init() {
  Register(preferReduceTypeParameter{})
}
