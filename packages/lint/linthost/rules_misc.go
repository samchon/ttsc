package linthost

import (
  "math"
  "slices"
  "strconv"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// radix: `parseInt(x)` without an explicit radix argument can trigger
// implementation-defined octal parsing in older environments. ESLint's
// default "always" mode requires the second argument and rejects a literal
// radix that is not an integer from 2 through 36.
// https://eslint.org/docs/latest/rules/radix
type radix struct{}

func (radix) Name() string           { return "radix" }
func (radix) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindCallExpression} }
func (radix) Check(ctx *Context, node *shimast.Node) {
  call := node.AsCallExpression()
  if call == nil {
    return
  }
  if !readsParseInt(ctx, call.Expression) {
    return
  }
  args := node.Arguments()
  // A spread in front of the radix or in its place may pass it.
  if slices.ContainsFunc(args[:min(len(args), 2)], func(arg *shimast.Node) bool {
    return arg.Kind == shimast.KindSpreadElement
  }) {
    return
  }
  if len(args) < 2 {
    ctx.Report(node, "Missing radix parameter.")
    return
  }
  radixArg := stripParens(args[1])
  // Only a radix whose value is known is judged: a number outside the integers
  // 2 through 36, a string, a boolean, `null` or `undefined` is invalid, while a
  // variable or call result cannot be checked statically. No negative number is
  // valid.
  if number := unsignedOperand(radixArg, shimast.KindPlusToken, shimast.KindMinusToken); number.Kind == shimast.KindNumericLiteral {
    negative := number != radixArg && radixArg.AsPrefixUnaryExpression().Operator == shimast.KindMinusToken
    if negative || !radixLiteralIsValid(numericLiteralText(number)) {
      ctx.Report(radixArg, "Invalid radix parameter.")
    }
    return
  }
  switch radixArg.Kind {
  case shimast.KindStringLiteral, shimast.KindNoSubstitutionTemplateLiteral,
    shimast.KindTrueKeyword, shimast.KindFalseKeyword, shimast.KindNullKeyword,
    shimast.KindUndefinedKeyword:
    ctx.Report(radixArg, "Invalid radix parameter.")
  case shimast.KindIdentifier:
    if readsUndefined(radixArg) {
      ctx.Report(radixArg, "Invalid radix parameter.")
    }
  }
}

// radixLiteralIsValid reports whether a numeric literal is an integer from 2
// through 36, the range parseInt accepts as a radix.
func radixLiteralIsValid(text string) bool {
  clean := strings.ReplaceAll(text, "_", "")
  value, err := strconv.ParseFloat(clean, 64)
  if err != nil {
    parsed, intErr := strconv.ParseInt(clean, 0, 64)
    if intErr != nil {
      return false
    }
    value = float64(parsed)
  }
  return value == math.Trunc(value) && value >= 2 && value <= 36
}

// noNewWrappers: `new String("")`, `new Number(0)`, `new Boolean(false)`
// build wrapper objects rarely intended.
// https://eslint.org/docs/latest/rules/no-new-wrappers
type noNewWrappers struct{}

func (noNewWrappers) Name() string           { return "no-new-wrappers" }
func (noNewWrappers) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindNewExpression} }
func (noNewWrappers) Check(ctx *Context, node *shimast.Node) {
  if name := readsGlobal(ctx, node.Expression(), "String", "Number", "Boolean"); name != "" {
    ctx.Report(node, "Do not use "+name+" as a constructor.")
  }
}

func init() {
  Register(radix{})
  Register(noNewWrappers{})
}
