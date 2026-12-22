// typescript/no-unnecessary-type-assertion: `x as T`, `<T>x`, and `x!`
// add nothing when the static type of `x` already equals `T` (or is
// already non-nullable, for the `!` form). typescript-eslint
// recommended-type-checked:
// https://typescript-eslint.io/rules/no-unnecessary-type-assertion/
package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

// noUnnecessaryTypeAssertion reports redundant `as`, type-prefix, and
// non-null assertions. Implementation notes:
//
//   - Type-aware: requires the Checker so the source expression's static
//     type can be compared against the asserted target. The shim
//     re-exports the unexported `GetTypeFromTypeNode` and
//     `IsTypeAssignableTo` methods directly, the same plumbing that the
//     sibling `non-nullable-type-assertion-style` rule uses.
//   - Two types count as one when they are assignable both ways and print
//     the same. Assignability alone also joins `any` with everything.
//   - An expression that reads its type from the assertion, such as an
//     object literal or a call of `get<T>(): T`, is left alone.
//   - A literal type is left alone outside a `const` declaration and a
//     readonly property, because the literal widens without the assertion.
//   - The `as const` form is intentionally skipped because it produces
//     a strictly narrower type than the source expression; `as const`
//     assertions on already-literal expressions are handled by the
//     companion `typescript/prefer-as-const` rule.
//   - For `x!` (NonNullExpression) the rule fires when the inner
//     expression's static type cannot hold `null` or `undefined` — the
//     `!` strips nothing. A variable that may be read before its first
//     assignment keeps its `!`.
type noUnnecessaryTypeAssertion struct{}

func (noUnnecessaryTypeAssertion) Name() string {
  return "typescript/no-unnecessary-type-assertion"
}
func (noUnnecessaryTypeAssertion) NeedsTypeChecker() bool {
  return true
}
func (noUnnecessaryTypeAssertion) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindAsExpression,
    shimast.KindTypeAssertionExpression,
    shimast.KindNonNullExpression,
  }
}
func (noUnnecessaryTypeAssertion) Check(ctx *Context, node *shimast.Node) {
  if ctx.Checker == nil {
    return
  }
  switch node.Kind {
  case shimast.KindAsExpression:
    as := node.AsAsExpression()
    if as == nil || as.Expression == nil || as.Type == nil {
      return
    }
    if isConstTypeReference(as.Type) {
      return
    }
    noUnnecessaryTypeAssertionCheckAssertion(ctx, node, as.Expression, as.Type)
  case shimast.KindTypeAssertionExpression:
    ta := node.AsTypeAssertion()
    if ta == nil || ta.Expression == nil || ta.Type == nil {
      return
    }
    if isConstTypeReference(ta.Type) {
      return
    }
    noUnnecessaryTypeAssertionCheckAssertion(ctx, node, ta.Expression, ta.Type)
  case shimast.KindNonNullExpression:
    nn := node.AsNonNullExpression()
    if nn == nil || nn.Expression == nil {
      return
    }
    sourceType := ctx.Checker.GetTypeAtLocation(nn.Expression)
    if sourceType == nil {
      return
    }
    if noUnnecessaryTypeAssertionIsNullable(ctx.Checker, sourceType) || readsBeforeAssignment(ctx, nn.Expression) {
      return
    }
    ctx.Report(node, "This assertion is unnecessary since it does not change the type of the expression.")
  }
}

// noUnnecessaryTypeAssertionCheckAssertion runs the shared logic for
// `expr as T` and `<T>expr`: report when the asserted type and source
// type are mutually assignable.
func noUnnecessaryTypeAssertionCheckAssertion(ctx *Context, node, expr, typeNode *shimast.Node) {
  sourceType := ctx.Checker.GetTypeAtLocation(expr)
  if sourceType == nil {
    return
  }
  assertedType := ctx.Checker.GetTypeFromTypeNode(typeNode)
  if assertedType == nil {
    return
  }
  // The assertion is redundant only when both sides describe the same set
  // of values.
  if !ctx.Checker.IsTypeAssignableTo(sourceType, assertedType) {
    return
  }
  if !ctx.Checker.IsTypeAssignableTo(assertedType, sourceType) {
    return
  }
  // Assignability both ways holds for different types as well: `any` and
  // everything, `{}` and `{ a?: string }`. The printed type tells them apart.
  if sourceType != assertedType && ctx.Checker.TypeToString(sourceType) != ctx.Checker.TypeToString(assertedType) {
    return
  }
  if takesTypeFromContext(ctx, expr) || holdsLiteralType(assertedType) && !keepsLiteralType(node) {
    return
  }
  ctx.Report(node, "This assertion is unnecessary since it does not change the type of the expression.")
}

// takesTypeFromContext reports whether expr reads its type from the assertion
// around it, so that the type the checker gives it is not its own.
func takesTypeFromContext(ctx *Context, expr *shimast.Node) bool {
  expr = stripParens(expr)
  if expr == nil {
    return false
  }
  switch expr.Kind {
  case shimast.KindObjectLiteralExpression, shimast.KindArrayLiteralExpression,
    shimast.KindArrowFunction, shimast.KindFunctionExpression,
    shimast.KindTaggedTemplateExpression, shimast.KindYieldExpression:
    return true
  case shimast.KindAwaitExpression:
    return takesTypeFromContext(ctx, expr.Expression())
  case shimast.KindConditionalExpression:
    conditional := expr.AsConditionalExpression()
    return takesTypeFromContext(ctx, conditional.WhenTrue) || takesTypeFromContext(ctx, conditional.WhenFalse)
  case shimast.KindBinaryExpression:
    binary := expr.AsBinaryExpression()
    return takesTypeFromContext(ctx, binary.Left) || takesTypeFromContext(ctx, binary.Right)
  case shimast.KindCallExpression, shimast.KindNewExpression:
    // `get<T>(): T` infers its result from the asserted type.
    if arguments, _ := noUnnecessaryTypeArgumentsExtract(expr); len(arguments) != 0 {
      return false
    }
    return len(noUnnecessaryTypeArgumentsResolveParameters(ctx, expr, expr.Expression())) != 0
  }
  return false
}

// holdsLiteralType reports whether t is a literal type or a union with one.
// `boolean` and a whole enum are unions of literals that nothing widens.
func holdsLiteralType(t *shimchecker.Type) bool {
  if t == nil || t.Flags()&shimchecker.TypeFlagsBoolean != 0 {
    return false
  }
  if t.Flags()&shimchecker.TypeFlagsUnion != 0 {
    if t.Flags()&(shimchecker.TypeFlagsEnum|shimchecker.TypeFlagsEnumLiteral) != 0 {
      return false
    }
    for _, part := range t.Types() {
      if part != nil && part.Flags()&shimchecker.TypeFlagsBooleanLiteral == 0 && holdsLiteralType(part) {
        return true
      }
    }
    return false
  }
  return t.Flags()&shimchecker.TypeFlagsLiteral != 0
}

// keepsLiteralType reports whether assertion initializes a `const` or a
// readonly property without an annotation. Both keep the literal type of their
// initializer, while every other place widens it without the assertion.
func keepsLiteralType(assertion *shimast.Node) bool {
  child, parent := outsideWrappers(assertion)
  if parent == nil {
    return false
  }
  switch parent.Kind {
  case shimast.KindVariableDeclaration:
    declaration := parent.AsVariableDeclaration()
    return declaration.Initializer == child && declaration.Type == nil && parent.Parent != nil &&
      parent.Parent.Flags&shimast.NodeFlagsBlockScoped == shimast.NodeFlagsConst
  case shimast.KindPropertyDeclaration:
    declaration := parent.AsPropertyDeclaration()
    return declaration.Initializer == child && declaration.Type == nil &&
      parent.ModifierFlags()&shimast.ModifierFlagsReadonly != 0
  }
  return false
}

// readsBeforeAssignment reports whether expr names a variable that was declared
// without a value in the same function. The checker refuses such a read until
// it sees an assignment, and `!` is what tells it that one happened.
func readsBeforeAssignment(ctx *Context, expr *shimast.Node) bool {
  expr = stripParens(expr)
  if expr == nil || expr.Kind != shimast.KindIdentifier {
    return false
  }
  symbol := ctx.Checker.GetSymbolAtLocation(expr)
  if symbol == nil {
    return false
  }
  node := shimast.SymbolValueDeclarationOf(symbol)
  if node == nil || node.Kind != shimast.KindVariableDeclaration || node.Parent == nil ||
    node.Parent.Kind != shimast.KindVariableDeclarationList || isAmbientDeclaration(node) {
    return false
  }
  if holder := node.Parent.Parent; holder != nil &&
    (holder.Kind == shimast.KindForInStatement || holder.Kind == shimast.KindForOfStatement) {
    return false
  }
  declaration := node.AsVariableDeclaration()
  return declaration.Initializer == nil && declaration.ExclamationToken == nil &&
    nearestFunctionLike(node) == nearestFunctionLike(expr)
}

// isConstTypeReference reports whether the type node is the bare
// identifier `const`, i.e. the `as const` syntax. The TypeScript parser
// represents `as const` as an AsExpression / TypeAssertion whose type
// node is a TypeReference to the identifier `const` rather than a real
// type — every other rule that touches assertion nodes needs to skip
// it because it is structurally an assertion but semantically a const
// context request.
func isConstTypeReference(typeNode *shimast.Node) bool {
  if typeNode == nil || typeNode.Kind != shimast.KindTypeReference {
    return false
  }
  ref := typeNode.AsTypeReferenceNode()
  if ref == nil {
    return false
  }
  return identifierText(ref.TypeName) == "const"
}

// noUnnecessaryTypeAssertionIsNullable reports whether t may hold `null` or
// `undefined`: by itself, in a union constituent, in every part of an
// intersection, or through the constraint of a type parameter. `any`,
// `unknown`, `void` and a type parameter without a constraint may.
func noUnnecessaryTypeAssertionIsNullable(checker *shimchecker.Checker, t *shimchecker.Type) bool {
  if t == nil {
    return true
  }
  flags := t.Flags()
  if flags&(shimchecker.TypeFlagsNull|shimchecker.TypeFlagsUndefined|shimchecker.TypeFlagsVoid|
    shimchecker.TypeFlagsAny|shimchecker.TypeFlagsUnknown) != 0 {
    return true
  }
  if flags&shimchecker.TypeFlagsInstantiableNonPrimitive != 0 {
    constraint := checker.GetBaseConstraintOfType(t)
    return constraint == t || noUnnecessaryTypeAssertionIsNullable(checker, constraint)
  }
  if flags&shimchecker.TypeFlagsIntersection != 0 {
    for _, part := range t.Types() {
      if !noUnnecessaryTypeAssertionIsNullable(checker, part) {
        return false
      }
    }
    return true
  }
  if flags&shimchecker.TypeFlagsUnion != 0 {
    for _, part := range t.Types() {
      if part == nil {
        continue
      }
      if noUnnecessaryTypeAssertionIsNullable(checker, part) {
        return true
      }
    }
  }
  return false
}

func init() {
  Register(noUnnecessaryTypeAssertion{})
}
