// unicorn/explicit-length-check: `if (xs.length)` reads as "is the array
// truthy" and `xs.length < 1` as a bound. Both ask whether the array is empty,
// and one spelling for each answer says so: `xs.length === 0`, and
// `xs.length > 0` or, by the option `non-zero`, `xs.length !== 0`.
//
// The rule reads each `.length` and `.size`. It reports a comparison with zero
// in another spelling, a `!` or `Boolean()` around the number or around its
// comparison, and the number itself where only its truth counts: as a condition,
// under a `!` or in a `Boolean()`, also through `&&` and `||`. In every other
// `&&` the number may be the result, so the comparison is a suggestion there.
// `text.length || 80` gives the number itself and passes. So do `this.length`,
// which the class defines, a member of an optional chain, which may be
// `undefined`, and a member of a constant object that holds no count.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/explicit-length-check.md
package linthost

import (
  "encoding/json"
  "errors"
  "math"
  "strconv"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type unicornExplicitLengthCheck struct{ optionsRule }

// unicornExplicitLengthCheckOptionsCache holds the comparison that says "not
// empty".
var unicornExplicitLengthCheckOptionsCache = newRuleOptionsCache(func(raw json.RawMessage) (unicornLengthComparison, error) {
  nonZero := unicornLengthComparison{shimast.KindGreaterThanToken, "> 0"}
  err := readRuleObject(raw, map[string]func(json.RawMessage) error{
    "non-zero": func(value json.RawMessage) error {
      var style string
      if textOption(&style)(value) != nil || style != "greater-than" && style != "not-equal" {
        return errors.New(`"greater-than" or "not-equal"`)
      }
      if style == "not-equal" {
        nonZero = unicornLengthComparison{shimast.KindExclamationEqualsEqualsToken, "!== 0"}
      }
      return nil
    },
  })
  return nonZero, err
})

// unicornLengthComparison is a comparison of a length with the zero behind it.
type unicornLengthComparison struct {
  operator shimast.Kind
  code     string
}

var unicornLengthIsZero = unicornLengthComparison{shimast.KindEqualsEqualsEqualsToken, "=== 0"}

func (unicornExplicitLengthCheck) Name() string { return "unicorn/explicit-length-check" }
func (unicornExplicitLengthCheck) ValidateOptions(raw json.RawMessage) error {
  _, err := unicornExplicitLengthCheckOptionsCache.get(raw)
  return err
}
func (unicornExplicitLengthCheck) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindPropertyAccessExpression}
}
func (unicornExplicitLengthCheck) Check(ctx *Context, node *shimast.Node) {
  property := identifierText(node.Name())
  if property != "length" && property != "size" || node.Flags&shimast.NodeFlagsOptionalChain != 0 ||
    stripParens(node.Expression()).Kind == shimast.KindThisKeyword || unicornHoldsNoCount(ctx, node) {
    return
  }
  nonZero, err := unicornExplicitLengthCheckOptionsCache.getForContext(ctx)
  if err != nil {
    return
  }

  check, isZero := unicornLengthCheckAround(node)
  isResult := false
  reported, negated := unicornBooleanCastAround(ctx, check)
  if check == node && reported == node && !unicornOnlyTruthCounts(ctx, node) {
    if !unicornIsConjunct(node) {
      return
    }
    isResult = true
  }
  wanted := nonZero
  if isZero != negated {
    wanted = unicornLengthIsZero
  }
  if operator, limit := unicornComparisonBehind(reported, node); operator == wanted.operator && limit == "0" {
    return
  }

  state := "not zero"
  if wanted == unicornLengthIsZero {
    state = "zero"
  }
  message := "Use `." + property + " " + wanted.code + "` when checking " + property + " is " + state + "."
  if unicornIsComparedNegation(reported) {
    ctx.Report(reported, message)
    return
  }
  src := ctx.File.Text()
  start, end := tokenRange(ctx.File, reported)
  lengthStart, lengthEnd := tokenRange(ctx.File, node)
  text := src[lengthStart:lengthEnd] + " " + wanted.code
  precedence := shimast.OperatorPrecedenceEquality
  if wanted.operator == shimast.KindGreaterThanToken {
    precedence = shimast.OperatorPrecedenceRelational
  }
  if needsParensAt(reported, precedence) {
    text = "(" + text + ")"
  }
  edit := TextEdit{Pos: start, End: end, Text: spliceText(src, start, end, text)}
  if isResult || hasCommentBetween(src, start, lengthStart) || hasCommentBetween(src, lengthEnd, end) {
    ctx.ReportSuggestion(reported, message, "Replace `."+property+"` with `."+property+" "+wanted.code+"`.", edit)
    return
  }
  ctx.ReportFix(reported, message, edit)
}

// unicornComparisonBehind returns the operator and the number of node when it
// compares length on its left side with a number.
func unicornComparisonBehind(node, length *shimast.Node) (shimast.Kind, string) {
  if node.Kind != shimast.KindBinaryExpression {
    return shimast.KindUnknown, ""
  }
  comparison := node.AsBinaryExpression()
  if limit := stripParens(comparison.Right); limit.Kind == shimast.KindNumericLiteral && stripParens(comparison.Left) == length {
    return comparison.OperatorToken.Kind, numericLiteralText(limit)
  }
  return shimast.KindUnknown, ""
}

// unicornLengthCheckAround returns the comparison around length that asks
// whether it is empty, and whether it asks for zero. A length without one is its
// own check for a number above zero.
func unicornLengthCheckAround(length *shimast.Node) (check *shimast.Node, isZero bool) {
  node := skipParents(length).Parent
  operator, limit := unicornComparisonBehind(node, length)
  if limit == "" && node.Kind == shimast.KindBinaryExpression {
    comparison := node.AsBinaryExpression()
    if left := stripParens(comparison.Left); left.Kind == shimast.KindNumericLiteral {
      operator, limit = preferIncludesFlipOperator(comparison.OperatorToken.Kind), numericLiteralText(left)
    }
  }
  switch {
  case limit == "0" && (operator == shimast.KindEqualsEqualsEqualsToken || operator == shimast.KindEqualsEqualsToken),
    limit == "1" && operator == shimast.KindLessThanToken:
    return node, true
  case limit == "0" && (operator == shimast.KindExclamationEqualsEqualsToken || operator == shimast.KindExclamationEqualsToken || operator == shimast.KindGreaterThanToken),
    limit == "1" && operator == shimast.KindGreaterThanEqualsToken:
    return node, false
  }
  return length, false
}

// unicornBooleanCastAround climbs the `!` and `Boolean()` around node. It
// returns the outermost of them, or node, and whether the result is negated.
func unicornBooleanCastAround(ctx *Context, node *shimast.Node) (outer *shimast.Node, negated bool) {
  for {
    operand := skipParents(node)
    parent := operand.Parent
    switch {
    case parent == nil:
      return node, negated
    case parent.Kind == shimast.KindPrefixUnaryExpression && parent.AsPrefixUnaryExpression().Operator == shimast.KindExclamationToken:
      negated = !negated
    case parent.Kind == shimast.KindCallExpression && len(parent.Arguments()) == 1 && isBooleanCallArgument(ctx, node):
    default:
      return node, negated
    }
    node = parent
  }
}

// unicornOnlyTruthCounts reports whether node, itself or through the `&&` and
// `||` around it, is a condition or the operand of a cast to a boolean.
func unicornOnlyTruthCounts(ctx *Context, node *shimast.Node) bool {
  chain := unicornLogicalChainAround(node)
  cast, _ := unicornBooleanCastAround(ctx, chain)
  return cast != chain || isInBooleanContext(chain)
}

// unicornIsComparedNegation reports whether node is the `!xs.length` of
// `!xs.length > 0`. That compares a boolean, and what the author meant is open.
func unicornIsComparedNegation(node *shimast.Node) bool {
  outer := skipParents(node)
  if node.Kind != shimast.KindPrefixUnaryExpression || outer.Parent.Kind != shimast.KindBinaryExpression {
    return false
  }
  binary := outer.Parent.AsBinaryExpression()
  switch binary.OperatorToken.Kind {
  case shimast.KindAmpersandAmpersandToken, shimast.KindBarBarToken, shimast.KindQuestionQuestionToken, shimast.KindCommaToken:
    return false
  }
  return binary.Left == outer
}

// unicornIsConjunct reports whether node is an operand of `&&`.
func unicornIsConjunct(node *shimast.Node) bool {
  parent := skipParents(node).Parent
  return parent.Kind == shimast.KindBinaryExpression &&
    parent.AsBinaryExpression().OperatorToken.Kind == shimast.KindAmpersandAmpersandToken
}

// unicornHoldsNoCount reports whether the member of a constant object literal is
// known to be no count: not a number, not an integer, or below zero.
func unicornHoldsNoCount(ctx *Context, member *shimast.Node) bool {
  object := stripParens(member.Expression())
  if object.Kind != shimast.KindIdentifier {
    return false
  }
  literal := stripParens(constantInitializer(ctx, object))
  if literal == nil || literal.Kind != shimast.KindObjectLiteralExpression {
    return false
  }
  var value *shimast.Node
  for _, property := range literal.AsObjectLiteralExpression().Properties.Nodes {
    key, known := staticPropertyName(property.Name())
    if !known {
      return false
    }
    if key != identifierText(member.Name()) {
      continue
    }
    if property.Kind != shimast.KindPropertyAssignment {
      return false
    }
    value = stripParens(property.AsPropertyAssignment().Initializer)
  }
  if value == nil {
    return true
  }
  sign := 1.0
  if value.Kind == shimast.KindPrefixUnaryExpression && value.AsPrefixUnaryExpression().Operator == shimast.KindMinusToken {
    sign, value = -1, stripParens(value.AsPrefixUnaryExpression().Operand)
  }
  switch value.Kind {
  case shimast.KindStringLiteral, shimast.KindNoSubstitutionTemplateLiteral, shimast.KindTrueKeyword, shimast.KindFalseKeyword, shimast.KindNullKeyword:
    return true
  case shimast.KindNumericLiteral:
    number, err := strconv.ParseFloat(numericLiteralText(value), 64)
    return err == nil && (sign*number < 0 || number != math.Trunc(number))
  }
  return readsBareGlobal(ctx, value, "NaN") || readsBareGlobal(ctx, value, "Infinity") || readsBareGlobal(ctx, value, "undefined")
}

func init() {
  Register(unicornExplicitLengthCheck{})
}
