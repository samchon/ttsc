// typescript/prefer-includes: prefer `array.includes(x)` over the
// `array.indexOf(x) !== -1` (and the related `=== -1`, `>= 0`, `< 0`,
// `> -1`) idioms. The `includes` form states the intent directly —
// "does the collection contain this value?" — and avoids the
// sentinel-vs-position confusion that comes with comparing an
// `indexOf` return value against `-1`. typescript-eslint:
// https://typescript-eslint.io/rules/prefer-includes/
//
// A test of a pattern that is one fixed text, `/abc/.test(s)`, asks the same of
// a string and is reported on the call.
//
// Type-aware. The receiver of `indexOf` must have an `includes` with the same
// parameters under the `lib` of the project. Arrays, tuples, strings, typed
// arrays and own types with such a pair have one. `any`, `unknown`, `never` and
// a type parameter without a constraint pass, because an `indexOf` of an unknown
// type may have no counterpart.
package linthost

import (
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

type preferIncludes struct{}

func (preferIncludes) Name() string { return "typescript/prefer-includes" }
func (preferIncludes) NeedsTypeChecker() bool {
  return true
}
func (preferIncludes) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindBinaryExpression, shimast.KindCallExpression}
}
func (preferIncludes) Check(ctx *Context, node *shimast.Node) {
  if ctx.Checker == nil {
    return
  }
  if node.Kind == shimast.KindCallExpression {
    if preferIncludesTestsFixedText(ctx, node) {
      ctx.Report(node, "Prefer `.includes(text)` over a test of a pattern that is one fixed text.")
    }
    return
  }
  bin := node.AsBinaryExpression()
  // One side of the comparison must be a `.indexOf(...)` call; the
  // other side must be a numeric sentinel (-1 or 0) and the operator
  // chosen so the boolean meaning is "is the value present".
  if !preferIncludesIsTargetedComparison(bin.OperatorToken.Kind) {
    return
  }
  if preferIncludesCheckSide(ctx, bin.Left, bin.Right, bin.OperatorToken.Kind, false) {
    ctx.Report(node, preferIncludesMessage)
    return
  }
  if preferIncludesCheckSide(ctx, bin.Right, bin.Left, bin.OperatorToken.Kind, true) {
    ctx.Report(node, preferIncludesMessage)
  }
}

const preferIncludesMessage = "Prefer `.includes(x)` over `.indexOf(x)` compared against `-1` / `0` — `.includes` states the containment intent directly."

// preferIncludesIsTargetedComparison reports whether the operator is
// one of the equality / ordering tokens the rule cares about. The
// rule fires on `===`, `!==`, `==`, `!=`, `<`, `<=`, `>`, `>=`; other
// operators leave the binary alone.
func preferIncludesIsTargetedComparison(kind shimast.Kind) bool {
  switch kind {
  case shimast.KindEqualsEqualsToken,
    shimast.KindEqualsEqualsEqualsToken,
    shimast.KindExclamationEqualsToken,
    shimast.KindExclamationEqualsEqualsToken,
    shimast.KindLessThanToken,
    shimast.KindLessThanEqualsToken,
    shimast.KindGreaterThanToken,
    shimast.KindGreaterThanEqualsToken:
    return true
  }
  return false
}

// preferIncludesCheckSide reports whether `call` is the
// `<receiver>.indexOf(arg)` call and `sentinel` is the numeric
// constant the comparison is paired with. `reversed` flips the
// direction of ordering operators so `arr.indexOf(x) > -1` and
// `-1 < arr.indexOf(x)` both match.
func preferIncludesCheckSide(
  ctx *Context,
  call, sentinel *shimast.Node,
  op shimast.Kind,
  reversed bool,
) bool {
  call = stripParens(call)
  if call.Kind != shimast.KindCallExpression {
    return false
  }
  callExpr := call.AsCallExpression()
  receiver, method, ok := promisePropertyAccessParts(callExpr.Expression)
  if !ok || method != "indexOf" {
    return false
  }
  value, ok := preferIncludesSentinelValue(tracedValue(ctx, sentinel))
  if !ok {
    return false
  }
  effectiveOp := op
  if reversed {
    effectiveOp = preferIncludesFlipOperator(op)
  }
  if !preferIncludesIsPresenceComparison(effectiveOp, value) {
    return false
  }
  return typeIsAlways(ctx.Checker, ctx.Checker.GetTypeAtLocation(receiver), func(part *shimchecker.Type) bool {
    return preferIncludesHasCounterpart(ctx.Checker, part)
  })
}

// preferIncludesHasCounterpart reports whether every `indexOf` that t declares
// stands beside an `includes` with the same parameters.
func preferIncludesHasCounterpart(checker *shimchecker.Checker, t *shimchecker.Type) bool {
  indexOf, includes := checker.GetPropertyOfType(t, "indexOf"), checker.GetPropertyOfType(t, "includes")
  if indexOf == nil || includes == nil {
    return false
  }
  candidates := shimast.SymbolDeclarationsOf(includes)
  for _, wanted := range shimast.SymbolDeclarationsOf(indexOf) {
    if !slices.ContainsFunc(candidates, func(declared *shimast.Node) bool {
      return preferIncludesTakesTheSame(wanted, declared)
    }) {
      return false
    }
  }
  return true
}

// preferIncludesTakesTheSame reports whether two functions spell the same
// parameters.
func preferIncludesTakesTheSame(a, b *shimast.Node) bool {
  if !shimast.IsFunctionLike(a) || !shimast.IsFunctionLike(b) {
    return false
  }
  fileOfA, fileOfB := shimast.GetSourceFileOfNode(a), shimast.GetSourceFileOfNode(b)
  return slices.EqualFunc(a.Parameters(), b.Parameters(), func(x, y *shimast.Node) bool {
    return nodeText(fileOfA, x) == nodeText(fileOfB, y)
  })
}

// preferIncludesTestsFixedText reports whether call is `/text/.test(value)` with
// a string value. The flag `i` ignores the case, and `g` and `y` start the match
// at an index that the pattern remembers.
func preferIncludesTestsFixedText(ctx *Context, call *shimast.Node) bool {
  arguments := call.Arguments()
  receiver, method, ok := promisePropertyAccessParts(call.Expression())
  if !ok || method != "test" || len(arguments) != 1 || arguments[0].Kind == shimast.KindSpreadElement {
    return false
  }
  pattern := preferIncludesPattern(ctx, tracedValue(ctx, receiver))
  if pattern == nil || strings.ContainsAny(pattern.Flags, "giy") || !regexpIsFixedText(regexpTermsOf(pattern)) {
    return false
  }
  value := ctx.Checker.GetTypeAtLocation(arguments[0])
  return typeIsString(ctx.Checker, value) && typeDeclares(ctx.Checker, value, "includes")
}

// preferIncludesPattern returns the pattern of `/text/` or `new RegExp("text")`,
// or nil for one that the source does not tell.
func preferIncludesPattern(ctx *Context, node *shimast.Node) *regexRegExpNode {
  if node == nil {
    return nil
  }
  var pattern *regexRegExpNode
  var err error
  switch node.Kind {
  case shimast.KindRegularExpressionLiteral:
    pattern, err = regexParseLiteral(nodeText(shimast.GetSourceFileOfNode(node), node))
  case shimast.KindNewExpression, shimast.KindCallExpression:
    texts := []string{"", ""}
    arguments := node.Arguments()
    if len(arguments) == 0 || len(arguments) > len(texts) || readsGlobal(ctx, node.Expression(), "RegExp") == "" {
      return nil
    }
    for index, argument := range arguments {
      value, kind, known := constantValue(ctx, argument)
      if !known || kind != "string" {
        return nil
      }
      texts[index] = value
    }
    pattern, err = regexParsePattern(texts[0], texts[1], true)
  default:
    return nil
  }
  if err != nil {
    return nil
  }
  return pattern
}

// preferIncludesSentinelValue returns the numeric sentinel encoded by
// `node`, recognizing the literals `-1`, `0`, and `1` (the only
// constants the rule's shapes reduce to). Returns ok=false for any
// other expression.
func preferIncludesSentinelValue(node *shimast.Node) (int, bool) {
  if node == nil {
    return 0, false
  }
  if node.Kind == shimast.KindNumericLiteral {
    switch numericLiteralText(node) {
    case "0":
      return 0, true
    case "1":
      return 1, true
    }
    return 0, false
  }
  if node.Kind != shimast.KindPrefixUnaryExpression {
    return 0, false
  }
  prefix := node.AsPrefixUnaryExpression()
  if prefix.Operand.Kind != shimast.KindNumericLiteral {
    return 0, false
  }
  text := numericLiteralText(prefix.Operand)
  switch prefix.Operator {
  case shimast.KindMinusToken:
    if text == "1" {
      return -1, true
    }
    if text == "0" {
      return 0, true
    }
  case shimast.KindPlusToken:
    if text == "0" {
      return 0, true
    }
    if text == "1" {
      return 1, true
    }
  }
  return 0, false
}

// preferIncludesFlipOperator returns the operator that has the same
// boolean meaning when the operands are swapped. `a < b` flipped is
// `b > a`, `a >= b` flipped is `b <= a`, and equality operators are
// symmetric so they are returned unchanged.
func preferIncludesFlipOperator(kind shimast.Kind) shimast.Kind {
  switch kind {
  case shimast.KindLessThanToken:
    return shimast.KindGreaterThanToken
  case shimast.KindLessThanEqualsToken:
    return shimast.KindGreaterThanEqualsToken
  case shimast.KindGreaterThanToken:
    return shimast.KindLessThanToken
  case shimast.KindGreaterThanEqualsToken:
    return shimast.KindLessThanEqualsToken
  }
  return kind
}

// preferIncludesIsPresenceComparison reports whether `op` paired with
// `value` is one of the equivalences for "the element is present":
// `!= -1`, `>= 0`, `> -1` mean "present"; `== -1`, `< 0`, `<= -1`
// mean "absent". Either polarity is rewritable to `includes(x)` (the
// "absent" cases negate the call), so both pass.
func preferIncludesIsPresenceComparison(op shimast.Kind, value int) bool {
  switch op {
  case shimast.KindExclamationEqualsToken, shimast.KindExclamationEqualsEqualsToken:
    return value == -1
  case shimast.KindEqualsEqualsToken, shimast.KindEqualsEqualsEqualsToken:
    return value == -1
  case shimast.KindGreaterThanEqualsToken:
    return value == 0
  case shimast.KindGreaterThanToken:
    return value == -1
  case shimast.KindLessThanToken:
    return value == 0
  case shimast.KindLessThanEqualsToken:
    return value == -1
  }
  return false
}

func init() {
  Register(preferIncludes{})
}
