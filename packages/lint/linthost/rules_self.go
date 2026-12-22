package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

// noSelfAssign: detect `x = x` / `obj.foo = obj.foo`, their logical forms such
// as `x ??= x`, and destructuring that copies a value onto itself. Both sides
// must be the same reference chain (see isSameReference), so a call on either
// side, whose result can differ between evaluations, is never reported.
// https://eslint.org/docs/latest/rules/no-self-assign
type noSelfAssign struct{}

func (noSelfAssign) Name() string           { return "no-self-assign" }
func (noSelfAssign) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindBinaryExpression} }
func (noSelfAssign) Check(ctx *Context, node *shimast.Node) {
  expr := node.AsBinaryExpression()
  if expr == nil || expr.OperatorToken == nil {
    return
  }
  switch expr.OperatorToken.Kind {
  case shimast.KindEqualsToken,
    shimast.KindAmpersandAmpersandEqualsToken,
    shimast.KindBarBarEqualsToken,
    shimast.KindQuestionQuestionEqualsToken:
  default:
    return
  }
  left := stripParens(expr.Left)
  right := stripParens(expr.Right)
  if left == nil || right == nil {
    return
  }
  if isAssignableLeftHand(left) {
    if isSameReference(left, right) {
      ctx.Report(node, noSelfAssignMessage)
    }
    return
  }
  noSelfAssignPattern(ctx, left, right)
}

const noSelfAssignMessage = "Self-assignment of a variable."

// noSelfAssignPattern reports each value of the literal `right` that the
// destructuring target `left` writes back where it came from. It pairs array
// elements by position and properties by static key, and stops where a spread
// makes the pairing unknown.
func noSelfAssignPattern(ctx *Context, left, right *shimast.Node) {
  left = stripParens(left)
  right = stripParens(right)
  if left == nil || right == nil {
    return
  }
  if isAssignableLeftHand(left) {
    if isSameReference(left, right) {
      ctx.Report(right, noSelfAssignMessage)
    }
    return
  }
  if left.Kind != right.Kind {
    return
  }
  switch left.Kind {
  case shimast.KindSpreadElement:
    noSelfAssignPattern(ctx, left.AsSpreadElement().Expression, right.AsSpreadElement().Expression)
  case shimast.KindArrayLiteralExpression:
    targets := left.AsArrayLiteralExpression().Elements.Nodes
    values := right.AsArrayLiteralExpression().Elements.Nodes
    for i := 0; i < len(targets) && i < len(values); i++ {
      // `[...a] = [...a, b]` gives `a` one value more.
      if targets[i].Kind == shimast.KindSpreadElement && i < len(values)-1 {
        return
      }
      noSelfAssignPattern(ctx, targets[i], values[i])
      if values[i].Kind == shimast.KindSpreadElement {
        return
      }
    }
  case shimast.KindObjectLiteralExpression:
    values := map[string]*shimast.Node{}
    for _, property := range right.AsObjectLiteralExpression().Properties.Nodes {
      if property.Kind == shimast.KindSpreadAssignment {
        // A later spread can replace every earlier property.
        values = map[string]*shimast.Node{}
        continue
      }
      // An accessor, a method or a later duplicate replaces the value too.
      if key := staticPropertyKey(nil, property.Name()); key != "" {
        values[key] = noSelfAssignPropertyValue(property)
      }
    }
    for _, property := range left.AsObjectLiteralExpression().Properties.Nodes {
      if property.Kind == shimast.KindSpreadAssignment {
        continue
      }
      if value := values[staticPropertyKey(nil, property.Name())]; value != nil {
        noSelfAssignPattern(ctx, noSelfAssignPropertyValue(property), value)
      }
    }
  }
}

// noSelfAssignPropertyValue returns the value or target a property holds, or
// nil when it has a default or is not a plain property.
func noSelfAssignPropertyValue(property *shimast.Node) *shimast.Node {
  switch property.Kind {
  case shimast.KindPropertyAssignment:
    return property.AsPropertyAssignment().Initializer
  case shimast.KindShorthandPropertyAssignment:
    if property.AsShorthandPropertyAssignment().ObjectAssignmentInitializer == nil {
      return property.Name()
    }
  }
  return nil
}

// isSameReference reports whether two expressions denote the same reference
// without evaluating anything: identifiers, `this`, `super` and literals with
// the same value, and property or element accesses whose objects and keys are
// themselves the same reference. Any other shape, notably a call, is never the
// same reference, because evaluating it twice can yield different values.
// `a.b`, `a?.b` and `a["b"]` read one member, while `a.#b` reads another.
// This mirrors the reference comparison ESLint's no-self-assign uses. A type
// assertion differs from its operand, since `x = x as T` changes a type.
func isSameReference(left, right *shimast.Node) bool {
  left = stripParens(left)
  right = stripParens(right)
  if left == nil || right == nil {
    return false
  }
  if a, ok := referenceMemberParts(left); ok {
    b, ok := referenceMemberParts(right)
    if !ok || a.private != b.private || !isSameReference(a.object, b.object) {
      return false
    }
    if a.staticKey != nil && b.staticKey != nil {
      return *a.staticKey == *b.staticKey
    }
    return isSameReference(a.dynamicKey, b.dynamicKey)
  }
  if left.Kind != right.Kind {
    return false
  }
  switch left.Kind {
  case shimast.KindIdentifier:
    return identifierText(left) == identifierText(right)
  case shimast.KindThisKeyword, shimast.KindSuperKeyword, shimast.KindTrueKeyword,
    shimast.KindFalseKeyword, shimast.KindNullKeyword:
    return true
  case shimast.KindStringLiteral, shimast.KindNoSubstitutionTemplateLiteral:
    return stringLiteralText(left) == stringLiteralText(right)
  case shimast.KindNumericLiteral, shimast.KindBigIntLiteral:
    return numericLiteralText(left) == numericLiteralText(right)
  }
  return false
}

// isAssignableLeftHand reports whether node is a single assignment target, an
// identifier or a member access. Destructuring targets are read by
// noSelfAssignPattern.
func isAssignableLeftHand(node *shimast.Node) bool {
  if node == nil {
    return false
  }
  switch node.Kind {
  case shimast.KindIdentifier, shimast.KindPropertyAccessExpression, shimast.KindElementAccessExpression:
    return true
  }
  return false
}

// noSelfCompare: `x === x`, `x !== x`, etc. Useful for catching typos
// where the developer meant to compare against a different value. Operands
// are compared as reference chains, so `f() === f()` is not reported.
// https://eslint.org/docs/latest/rules/no-self-compare
type noSelfCompare struct{}

func (noSelfCompare) Name() string           { return "no-self-compare" }
func (noSelfCompare) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindBinaryExpression} }
func (noSelfCompare) Check(ctx *Context, node *shimast.Node) {
  expr := node.AsBinaryExpression()
  if expr == nil || expr.OperatorToken == nil {
    return
  }
  if !isComparisonOperator(expr.OperatorToken.Kind) {
    return
  }
  left := stripParens(expr.Left)
  right := stripParens(expr.Right)
  if left == nil || right == nil {
    return
  }
  if isSameReference(left, right) {
    ctx.Report(node, "Comparing to itself is potentially pointless.")
  }
}

// isComparisonOperator reports whether kind is one of the eight standard
// comparison operators: ==, ===, !=, !==, <, >, <=, >=. Rules whose upstream
// operator set spans both equality and ordering (no-self-compare, use-isnan,
// no-compare-neg-zero, yoda) gate on this one.
func isComparisonOperator(kind shimast.Kind) bool {
  switch kind {
  case
    shimast.KindEqualsEqualsToken,
    shimast.KindEqualsEqualsEqualsToken,
    shimast.KindExclamationEqualsToken,
    shimast.KindExclamationEqualsEqualsToken,
    shimast.KindLessThanToken,
    shimast.KindGreaterThanToken,
    shimast.KindLessThanEqualsToken,
    shimast.KindGreaterThanEqualsToken:
    return true
  }
  return false
}

// isEqualityOperator reports whether kind is one of the four equality
// operators: ==, ===, !=, !==. It is the sameness-testing half of
// isComparisonOperator, for the rules whose upstream operator set stops at
// equality (valid-typeof, security/detect-possible-timing-attacks): the four
// relational operators order their operands instead of testing them for
// identity.
func isEqualityOperator(kind shimast.Kind) bool {
  switch kind {
  case
    shimast.KindEqualsEqualsToken,
    shimast.KindEqualsEqualsEqualsToken,
    shimast.KindExclamationEqualsToken,
    shimast.KindExclamationEqualsEqualsToken:
    return true
  }
  return false
}

func init() {
  Register(noSelfAssign{})
  Register(noSelfCompare{})
}
