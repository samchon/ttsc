// typescript/no-base-to-string: a string-coercion context that
// resolves `toString` to the default `Object.prototype.toString`
// produces the useless `"[object Object]"` placeholder at runtime.
// typescript-eslint:
// https://typescript-eslint.io/rules/no-base-to-string/
//
// Type-aware. The rule visits the three shapes that implicitly coerce
// a value through `toString`:
//
//   - `${x}` — every interpolated expression in a TemplateExpression;
//   - `x + y` and `x += y` — when one operand is statically string-typed the
//     other operand is coerced;
//   - `String(x)` — explicit one-argument coercion.
//
// A type is "safely stringifiable" when it is a primitive-like type
// (`string`-/`number`-/`bigint`-/`boolean`-like, `null`, `undefined`,
// `void`), when the Checker reports it as `any` / `unknown` / `never`
// (those escape strict reasoning the same way `await-thenable` lets them
// pass), when it overrides `toString` away from the global `Object`
// interface or declares `Symbol.toPrimitive`, or when it is an `Error`,
// a `RegExp`, a `URL` or `URLSearchParams`. Unions are safe only when
// every constituent is safe; intersections are safe when any constituent
// is safe.
package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

type noBaseToString struct{}

func (noBaseToString) Name() string { return "typescript/no-base-to-string" }
func (noBaseToString) NeedsTypeChecker() bool {
  return true
}
func (noBaseToString) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindTemplateExpression,
    shimast.KindBinaryExpression,
    shimast.KindCallExpression,
  }
}
func (noBaseToString) Check(ctx *Context, node *shimast.Node) {
  if ctx.Checker == nil {
    return
  }
  switch node.Kind {
  case shimast.KindTemplateExpression:
    expr := node.AsTemplateExpression()
    // A tag receives the values themselves and decides what they become.
    if expr == nil || expr.TemplateSpans == nil || node.Parent != nil && node.Parent.Kind == shimast.KindTaggedTemplateExpression {
      return
    }
    for _, spanNode := range expr.TemplateSpans.Nodes {
      span := spanNode.AsTemplateSpan()
      if span == nil || span.Expression == nil {
        continue
      }
      reportIfBaseToString(ctx, span.Expression)
    }
  case shimast.KindBinaryExpression:
    bin := node.AsBinaryExpression()
    if bin == nil || bin.OperatorToken == nil ||
      bin.OperatorToken.Kind != shimast.KindPlusToken && bin.OperatorToken.Kind != shimast.KindPlusEqualsToken {
      return
    }
    left := stripParens(bin.Left)
    right := stripParens(bin.Right)
    if left == nil || right == nil {
      return
    }
    leftType := ctx.Checker.GetTypeAtLocation(left)
    rightType := ctx.Checker.GetTypeAtLocation(right)
    // `+` asks `valueOf` before `toString`, so an own `valueOf` answers here.
    if isStringLikeType(leftType) {
      if !isSafeToStringType(ctx.Checker, rightType, "toString", "valueOf") {
        ctx.Report(right, baseToStringMessage)
      }
    } else if isStringLikeType(rightType) && bin.OperatorToken.Kind == shimast.KindPlusToken {
      if !isSafeToStringType(ctx.Checker, leftType, "toString", "valueOf") {
        ctx.Report(left, baseToStringMessage)
      }
    }
  case shimast.KindCallExpression:
    call := node.AsCallExpression()
    if call == nil || call.Expression == nil || call.Arguments == nil {
      return
    }
    if len(call.Arguments.Nodes) != 1 || readsGlobal(ctx, call.Expression, "String") == "" {
      return
    }
    reportIfBaseToString(ctx, call.Arguments.Nodes[0])
  }
}

const baseToStringMessage = "Value implicitly coerces to '[object Object]'. Override `toString` or pass an explicit string representation."

func reportIfBaseToString(ctx *Context, expr *shimast.Node) {
  if expr == nil {
    return
  }
  t := ctx.Checker.GetTypeAtLocation(expr)
  if isSafeToStringType(ctx.Checker, t, "toString") {
    return
  }
  ctx.Report(expr, baseToStringMessage)
}

// isStringLikeType reports whether t is provably string-typed (a
// literal, the primitive, a template-literal type, or any combination
// thereof). Used to decide whether the OTHER operand of a `+`
// expression is being coerced.
func isStringLikeType(t *shimchecker.Type) bool {
  if t == nil {
    return false
  }
  flags := t.Flags()
  if flags&shimchecker.TypeFlagsStringLike != 0 {
    return true
  }
  if flags&shimchecker.TypeFlagsUnion != 0 {
    for _, part := range t.Types() {
      if !isStringLikeType(part) {
        return false
      }
    }
    return true
  }
  return false
}

// isSafeToStringType reports whether `t` can be implicitly coerced to a
// string without producing the default `Object.prototype.toString`
// output. Union constituents must all be safe; intersection constituents
// are safe when any one of them is. The `any` / `unknown` / `never` cases
// pass because flagging them would explode at generic-helper boundaries —
// the same conservatism `no-floating-promises` adopts. A type parameter
// answers as its constraint, and one without a constraint as `unknown`.
// `methods` names the conversion methods that the context may call.
func isSafeToStringType(checker *shimchecker.Checker, t *shimchecker.Type, methods ...string) bool {
  if checker == nil || t == nil {
    return true
  }
  flags := t.Flags()
  if flags&(shimchecker.TypeFlagsAny|shimchecker.TypeFlagsUnknown|shimchecker.TypeFlagsNever) != 0 {
    return true
  }
  if flags&(shimchecker.TypeFlagsStringLike|
    shimchecker.TypeFlagsNumberLike|
    shimchecker.TypeFlagsBigIntLike|
    shimchecker.TypeFlagsBooleanLike|
    shimchecker.TypeFlagsNull|
    shimchecker.TypeFlagsUndefined|
    shimchecker.TypeFlagsVoid) != 0 {
    return true
  }
  if flags&shimchecker.TypeFlagsInstantiableNonPrimitive != 0 {
    constraint := checker.GetBaseConstraintOfType(t)
    return constraint == t || isSafeToStringType(checker, constraint, methods...)
  }
  if flags&shimchecker.TypeFlagsUnion != 0 {
    for _, part := range t.Types() {
      if !isSafeToStringType(checker, part, methods...) {
        return false
      }
    }
    return true
  }
  if flags&shimchecker.TypeFlagsIntersection != 0 {
    for _, part := range t.Types() {
      if isSafeToStringType(checker, part, methods...) {
        return true
      }
    }
    return false
  }
  for _, method := range methods {
    if typeOverridesObjectMethod(checker, t, method) {
      return true
    }
  }
  if name := shimchecker.Checker_getPropertyNameForKnownSymbolName(checker, "toPrimitive"); name != "" && checker.GetPropertyOfType(t, name) != nil {
    return true
  }
  return printsItselfByLibrary(checker, t, map[*shimchecker.Type]struct{}{})
}

// typeOverridesObjectMethod reports whether `t` carries a conversion method
// that is NOT the default declaration on the global `Object` interface.
// The lib.es5.d.ts `Object` interface declares `toString(): string`; a
// custom override is what makes coercion meaningful at runtime. A type that
// shows no such method, not even the inherited one, proves nothing.
func typeOverridesObjectMethod(checker *shimchecker.Checker, t *shimchecker.Type, name string) bool {
  prop := checker.GetPropertyOfType(t, name)
  if prop == nil {
    return name == "toString"
  }
  for _, decl := range shimast.SymbolDeclarationsOf(prop) {
    if decl == nil {
      continue
    }
    if !isGlobalObjectMember(decl) {
      return true
    }
  }
  return false
}

// printsItselfByLibrary reports whether t is, or inherits from, a library type
// that overrides `toString` at runtime while its declaration names none.
func printsItselfByLibrary(checker *shimchecker.Checker, t *shimchecker.Type, seen map[*shimchecker.Type]struct{}) bool {
  if t == nil || t.Symbol() == nil {
    return false
  }
  if _, ok := seen[t]; ok {
    return false
  }
  seen[t] = struct{}{}
  symbol := t.Symbol()
  switch shimast.SymbolNameOf(symbol) {
  case "Error", "RegExp", "URL", "URLSearchParams":
    if checker.IsLibSymbolForHoverVerbosity(symbol) {
      return true
    }
  }
  declared := checker.GetDeclaredTypeOfSymbol(symbol)
  if declared == nil || declared.ObjectFlags()&shimchecker.ObjectFlagsClassOrInterface == 0 {
    return false
  }
  for _, base := range checker.GetBaseTypes(declared) {
    if printsItselfByLibrary(checker, base, seen) {
      return true
    }
  }
  return false
}

// isGlobalObjectMember reports whether `decl` is a member of the global
// `Object` interface in lib.es5.d.ts, which states the default conversion.
// A member of anything else (Array, Date, user classes, etc.) counts as a
// real override.
func isGlobalObjectMember(decl *shimast.Node) bool {
  parent := decl.Parent
  if parent == nil {
    return false
  }
  if parent.Kind != shimast.KindInterfaceDeclaration {
    return false
  }
  iface := parent.AsInterfaceDeclaration()
  if iface == nil {
    return false
  }
  return identifierText(iface.Name()) == "Object"
}

func init() {
  Register(noBaseToString{})
}
