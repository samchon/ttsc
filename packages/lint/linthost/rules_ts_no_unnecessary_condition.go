// typescript/no-unnecessary-condition: a conditional whose test expression
// has a type that can only ever evaluate to one truthiness — `if ({})`,
// `if (null)`, `while ("")` — branches that never run (or always run) and
// almost always reflect a logic error. The runtime takes the static
// answer that the type system already had, so naming the constant intent
// explicitly (`if (true)`, deleting the dead arm, or widening the type)
// is the fix. typescript-eslint:
// https://typescript-eslint.io/rules/no-unnecessary-condition/
//
// Type-aware. Without a Checker the rule cannot tell `null` apart from
// `string | null`, so Context.Checker == nil short-circuits each Check to
// a no-op the way `strict-boolean-expressions` and `no-misused-promises`
// do.
package linthost

import (
  "fmt"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

// truthState is what the static type of a tested expression says about its
// truthiness. The rule reports a fixed one and stays silent on an open one.
type truthState int

const (
  truthStateOpen truthState = iota
  truthStateAlwaysTruthy
  truthStateAlwaysFalsy
)

type noUnnecessaryCondition struct{}

func (noUnnecessaryCondition) Name() string { return "typescript/no-unnecessary-condition" }
func (noUnnecessaryCondition) NeedsTypeChecker() bool {
  return true
}
func (noUnnecessaryCondition) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindIfStatement,
    shimast.KindWhileStatement,
    shimast.KindDoStatement,
    shimast.KindForStatement,
    shimast.KindConditionalExpression,
    shimast.KindBinaryExpression,
    shimast.KindPrefixUnaryExpression,
  }
}
func (noUnnecessaryCondition) Check(ctx *Context, node *shimast.Node) {
  if ctx.Checker == nil {
    return
  }
  switch node.Kind {
  case shimast.KindIfStatement:
    if stmt := node.AsIfStatement(); stmt != nil {
      noUnnecessaryConditionReport(ctx, stmt.Expression)
    }
  case shimast.KindWhileStatement:
    if stmt := node.AsWhileStatement(); stmt != nil {
      noUnnecessaryConditionReport(ctx, stmt.Expression)
    }
  case shimast.KindDoStatement:
    if stmt := node.AsDoStatement(); stmt != nil {
      noUnnecessaryConditionReport(ctx, stmt.Expression)
    }
  case shimast.KindForStatement:
    if stmt := node.AsForStatement(); stmt != nil {
      noUnnecessaryConditionReport(ctx, stmt.Condition)
    }
  case shimast.KindConditionalExpression:
    if expr := node.AsConditionalExpression(); expr != nil {
      noUnnecessaryConditionReport(ctx, expr.Condition)
    }
  case shimast.KindPrefixUnaryExpression:
    expr := node.AsPrefixUnaryExpression()
    if expr != nil && expr.Operator == shimast.KindExclamationToken {
      noUnnecessaryConditionReport(ctx, expr.Operand)
    }
  case shimast.KindBinaryExpression:
    bin := node.AsBinaryExpression()
    if bin == nil || bin.OperatorToken == nil {
      return
    }
    // Only `&&` / `||` test their left operand for truthiness. `??`
    // short-circuits on nullish, not on falsy, and is intentionally
    // out of scope — its dedicated rule
    // `no-unnecessary-nullish-coalescing` covers that pattern.
    switch bin.OperatorToken.Kind {
    case shimast.KindAmpersandAmpersandToken, shimast.KindBarBarToken:
      noUnnecessaryConditionReport(ctx, bin.Left)
    }
  }
}

// noUnnecessaryConditionReport flags `expr` when its static type proves
// the runtime truthiness is fixed. The visit of an `&&` / `||` judges its
// left operand and the visit of a `!` its own, wherever they stand, so only
// the right operand of a tested `&&` / `||` is picked up here. Wrapping
// parens are skipped via stripParens.
func noUnnecessaryConditionReport(ctx *Context, expr *shimast.Node) {
  if expr == nil {
    return
  }
  expr = stripParens(expr)
  if expr == nil {
    return
  }
  if expr.Kind == shimast.KindBinaryExpression {
    bin := expr.AsBinaryExpression()
    if bin != nil && bin.OperatorToken != nil {
      switch bin.OperatorToken.Kind {
      case shimast.KindAmpersandAmpersandToken, shimast.KindBarBarToken:
        noUnnecessaryConditionReport(ctx, bin.Right)
        return
      }
    }
  }
  switch expr.Kind {
  case shimast.KindTrueKeyword, shimast.KindFalseKeyword:
    // `while (true)` names its intent, which is what the rule asks for.
    return
  case shimast.KindPrefixUnaryExpression:
    if expr.AsPrefixUnaryExpression().Operator == shimast.KindExclamationToken {
      return
    }
  case shimast.KindObjectLiteralExpression:
    ctx.Report(expr, "Unnecessary conditional, value is always truthy.")
    return
  }
  t := ctx.Checker.GetTypeAtLocation(expr)
  if t == nil {
    return
  }
  switch noUnnecessaryConditionEvaluate(ctx.Checker, t) {
  case truthStateAlwaysTruthy:
    if noUnnecessaryConditionMayBeMissing(ctx.Checker, expr) {
      return
    }
    ctx.Report(expr, "Unnecessary conditional, value is always truthy.")
  case truthStateAlwaysFalsy:
    ctx.Report(expr, "Unnecessary conditional, value is always falsy.")
  }
}

// noUnnecessaryConditionMayBeMissing reports whether expr reads a value through
// an index signature or an array, at its end or before a `?.` of its chain. The
// declared type leaves out the `undefined` of an absent entry.
func noUnnecessaryConditionMayBeMissing(checker *shimchecker.Checker, expr *shimast.Node) bool {
  for expr = stripParens(expr); expr != nil; expr = stripParens(expr.Expression()) {
    switch expr.Kind {
    case shimast.KindPropertyAccessExpression, shimast.KindElementAccessExpression:
      if member, ok := referenceMemberParts(expr); ok && !member.private &&
        !noUnnecessaryConditionDeclares(checker, checker.GetTypeAtLocation(member.object), member.staticKey) {
        return true
      }
    case shimast.KindCallExpression:
    default:
      return false
    }
    if expr.Flags&shimast.NodeFlagsOptionalChain == 0 {
      return false
    }
  }
  return false
}

// noUnnecessaryConditionDeclares reports whether every non-nullable constituent
// of holder declares a property named key. A nil key is one that is not static.
func noUnnecessaryConditionDeclares(checker *shimchecker.Checker, holder *shimchecker.Type, key *string) bool {
  if holder == nil || key == nil {
    return false
  }
  for _, part := range promiseUnionParts(constrainedPromiseType(checker, holder)) {
    if part == nil || part.Flags()&(shimchecker.TypeFlagsNull|shimchecker.TypeFlagsUndefined) != 0 {
      continue
    }
    if checker.GetPropertyOfType(part, *key) == nil {
      return false
    }
  }
  return true
}

// noUnnecessaryConditionHoldsPrimitives reports whether an object type also
// accepts primitives: `{}` and the library interfaces around them.
func noUnnecessaryConditionHoldsPrimitives(checker *shimchecker.Checker, t *shimchecker.Type) bool {
  if symbol := t.Symbol(); symbol != nil {
    switch shimast.SymbolNameOf(symbol) {
    case "Object", "String", "Number", "Boolean", "BigInt":
      if checker.IsLibSymbolForHoverVerbosity(symbol) {
        return true
      }
    }
  }
  return len(checker.GetPropertiesOfType(t)) == 0 && checker.TypeToString(t) == "{}"
}

// noUnnecessaryConditionEvaluate reads the truthiness that every value of t
// has. A union has one only if its constituents agree. An intersection stays
// open, because the rule does not read a branded primitive.
func noUnnecessaryConditionEvaluate(checker *shimchecker.Checker, t *shimchecker.Type) truthState {
  flags := t.Flags()
  if flags&shimchecker.TypeFlagsUnion != 0 {
    parts := t.Types()
    state := noUnnecessaryConditionEvaluate(checker, parts[0])
    for _, part := range parts[1:] {
      if noUnnecessaryConditionEvaluate(checker, part) != state {
        return truthStateOpen
      }
    }
    return state
  }
  if flags&(shimchecker.TypeFlagsNull|shimchecker.TypeFlagsUndefined|shimchecker.TypeFlagsVoid) != 0 {
    return truthStateAlwaysFalsy
  }
  if flags&shimchecker.TypeFlagsBooleanLiteral != 0 {
    if checker.TypeToString(t) == "false" {
      return truthStateAlwaysFalsy
    }
    return truthStateAlwaysTruthy
  }
  if flags&(shimchecker.TypeFlagsStringLiteral|shimchecker.TypeFlagsNumberLiteral) != 0 {
    // The value answers, because the type of an enum member prints its name.
    // `0`, `0.0` and `-0` all print as `0`. An enum member can hold `NaN`.
    value := fmt.Sprint(t.AsLiteralType().Value())
    if value == "" || flags&shimchecker.TypeFlagsNumberLiteral != 0 && (value == "0" || value == "NaN") {
      return truthStateAlwaysFalsy
    }
    return truthStateAlwaysTruthy
  }
  if flags&shimchecker.TypeFlagsBigIntLiteral != 0 {
    if checker.TypeToString(t) == "0n" {
      return truthStateAlwaysFalsy
    }
    return truthStateAlwaysTruthy
  }
  if flags&(shimchecker.TypeFlagsObject|shimchecker.TypeFlagsNonPrimitive|shimchecker.TypeFlagsESSymbolLike) != 0 {
    // A non-nullable object value is always truthy, and so is a symbol.
    // Arrays, class instances, functions, and structural records all share
    // this contract; only `null` / `undefined` make an object position
    // falsy and those flags route to the always-falsy branch above.
    if flags&shimchecker.TypeFlagsObject != 0 && noUnnecessaryConditionHoldsPrimitives(checker, t) {
      return truthStateOpen
    }
    return truthStateAlwaysTruthy
  }
  // Plain `string` / `number` / `bigint`, `any`, a type parameter or an
  // intersection may hold both truthy and falsy values.
  return truthStateOpen
}

func init() {
  Register(noUnnecessaryCondition{})
}
