// typescript/restrict-plus-operands: the `+` operator is overloaded in
// JavaScript — it numerically adds two numbers, lexically concatenates
// two strings, and silently coerces every other combination. `1 + "a"`
// becomes `"1a"`, `null + 5` becomes `5`, `{} + 1` becomes `"[object
// Object]1"`. Each of these is almost always a bug: the author meant
// either numeric addition or explicit string concatenation, not the
// runtime's lossy fallback. typescript-eslint:
// https://typescript-eslint.io/rules/restrict-plus-operands/
package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

// restrictPlusOperands fires on `<lhs> + <rhs>` when the operands are
// not both number-like, both string-like, or both bigint-like. The
// rule is type-aware: without a Checker it cannot prove the operand
// kinds, so it bails out to avoid false positives on plain JS or on
// files that opt out of typechecking. `any` / `unknown` / `never`
// operands are treated as unrestricted to keep false positives off
// generic helpers; the upstream rule does the same.
type restrictPlusOperands struct{}

func (restrictPlusOperands) Name() string { return "typescript/restrict-plus-operands" }
func (restrictPlusOperands) NeedsTypeChecker() bool {
  return true
}
func (restrictPlusOperands) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindBinaryExpression}
}
func (restrictPlusOperands) Check(ctx *Context, node *shimast.Node) {
  if ctx.Checker == nil {
    return
  }
  expr := node.AsBinaryExpression()
  if expr == nil || expr.OperatorToken == nil {
    return
  }
  // `a += b` coerces like `a + b`.
  if expr.OperatorToken.Kind != shimast.KindPlusToken && expr.OperatorToken.Kind != shimast.KindPlusEqualsToken {
    return
  }
  if expr.Left == nil || expr.Right == nil {
    return
  }
  left := ctx.Checker.GetTypeAtLocation(expr.Left)
  right := ctx.Checker.GetTypeAtLocation(expr.Right)
  if left == nil || right == nil {
    return
  }
  leftKind := restrictPlusOperandsKind(ctx.Checker, left)
  rightKind := restrictPlusOperandsKind(ctx.Checker, right)
  // Skip when the type of either side says nothing: any, unknown, never
  // or a type parameter without a constraint.
  if leftKind == restrictPlusOperandsAny || rightKind == restrictPlusOperandsAny {
    return
  }
  if leftKind == rightKind && leftKind != restrictPlusOperandsOther {
    return
  }
  ctx.Report(node, "Operands of `+` must both be `number`, both `string`, or both `bigint`. Mixed or non-primitive operands are silently coerced by the runtime and almost always a bug.")
}

// restrictPlusOperandsKind classifies t as one of the four buckets the
// rule cares about. A union is accepted only when every constituent
// lands in the same primitive bucket — `string | number` is
// deliberately rejected because each branch would coerce the other
// side differently at runtime. A constituent whose type says nothing does not
// count, so for an unconstrained `T` the union `string | T` is judged as
// `string`. One part of an intersection is enough, so a branded string is a
// string.
type restrictPlusOperandsBucket int

const (
  restrictPlusOperandsOther restrictPlusOperandsBucket = iota
  restrictPlusOperandsAny
  restrictPlusOperandsNumber
  restrictPlusOperandsString
  restrictPlusOperandsBigInt
)

func restrictPlusOperandsKind(checker *shimchecker.Checker, t *shimchecker.Type) restrictPlusOperandsBucket {
  is := func(flags shimchecker.TypeFlags) bool { return typeIsAlwaysOf(checker, t, flags) }
  switch {
  case is(shimchecker.TypeFlagsStringLike):
    return restrictPlusOperandsString
  case is(shimchecker.TypeFlagsNumberLike):
    return restrictPlusOperandsNumber
  case is(shimchecker.TypeFlagsBigIntLike):
    return restrictPlusOperandsBigInt
  case is(typeFlagsOpen):
    return restrictPlusOperandsAny
  // From here on t is a union, and its open members leave the others to decide.
  case is(shimchecker.TypeFlagsStringLike | typeFlagsOpen):
    return restrictPlusOperandsString
  case is(shimchecker.TypeFlagsNumberLike | typeFlagsOpen):
    return restrictPlusOperandsNumber
  case is(shimchecker.TypeFlagsBigIntLike | typeFlagsOpen):
    return restrictPlusOperandsBigInt
  }
  return restrictPlusOperandsOther
}

func init() {
  Register(restrictPlusOperands{})
}
