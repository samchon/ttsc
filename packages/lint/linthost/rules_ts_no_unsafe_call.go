// typescript/no-unsafe-call: invoking a value whose static type is
// `any` discards every signature check the type system would otherwise
// perform. The runtime call still happens, but the parameter list is
// unchecked, the return type is `any`, and any downstream use of the
// result silently spreads the `any` further. typescript-eslint:
// https://typescript-eslint.io/rules/no-unsafe-call/
//
// Type-aware. The rule visits the three syntactic invocation shapes —
// `f(...)`, `new F(...)`, and the tagged-template form `f` + “"x"“ —
// and reports when the callee resolves to a type whose flags include
// `TypeFlagsAny`, or to the library's `Function`, which accepts any argument
// and returns `any`. `unknown` is intentionally not flagged: it requires a
// narrowing assertion before the call, which is the explicit ergonomics
// the upstream rule pushes toward. `never` is also skipped — a never
// callee means the code is unreachable, which is a different rule's
// concern.
package linthost

import (
  "slices"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

type noUnsafeCall struct{}

func (noUnsafeCall) Name() string { return "typescript/no-unsafe-call" }
func (noUnsafeCall) NeedsTypeChecker() bool {
  return true
}
func (noUnsafeCall) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindCallExpression,
    shimast.KindNewExpression,
    shimast.KindTaggedTemplateExpression,
  }
}
func (noUnsafeCall) Check(ctx *Context, node *shimast.Node) {
  if ctx.Checker == nil {
    return
  }
  var callee *shimast.Node
  switch node.Kind {
  case shimast.KindCallExpression:
    if call := node.AsCallExpression(); call != nil {
      callee = call.Expression
    }
  case shimast.KindNewExpression:
    if ne := node.AsNewExpression(); ne != nil {
      callee = ne.Expression
    }
  case shimast.KindTaggedTemplateExpression:
    if tag := node.AsTaggedTemplateExpression(); tag != nil {
      callee = tag.Tag
    }
  }
  if callee == nil {
    return
  }
  if callee.Kind == shimast.KindImportKeyword {
    // The keyword of `import(…)` has no type of its own.
    return
  }
  t := ctx.Checker.GetTypeAtLocation(callee)
  switch {
  case typeIsUnsafeAny(t):
    ctx.Report(callee, noUnsafeCallMessage)
  case noUnsafeCallIsUntypedFunction(ctx.Checker, t, node.Kind == shimast.KindNewExpression):
    ctx.Report(callee, noUnsafeCallFunctionMessage)
  }
}

const noUnsafeCallMessage = "Unsafe call of a value typed as `any`. Narrow the callee to a concrete signature before invoking it."

const noUnsafeCallFunctionMessage = "Unsafe call of a value typed as `Function`, which checks no argument and returns `any`. Declare a concrete signature instead."

// noUnsafeCallIsUntypedFunction reports whether t is the library's `Function`,
// or a type that extends it, without a signature that fits the call. `new` also
// accepts a function, unless it returns nothing.
func noUnsafeCallIsUntypedFunction(checker *shimchecker.Checker, t *shimchecker.Type, construct bool) bool {
  if t == nil {
    return false
  }
  t = typeBehindParameter(checker, t)
  if !typeExtendsLibraryFunction(checker, t, nil) ||
    len(checker.GetSignaturesOfType(t, shimchecker.SignatureKindConstruct)) != 0 {
    return false
  }
  for _, signature := range checker.GetSignaturesOfType(t, shimchecker.SignatureKindCall) {
    returned := checker.GetReturnTypeOfSignature(signature)
    if !construct || returned == nil || returned.Flags()&shimchecker.TypeFlagsVoid == 0 {
      return false
    }
  }
  return true
}

// typeExtendsLibraryFunction reports whether t is the `Function` interface of
// the library or has it among its base types. seen guards against a circular
// declaration.
func typeExtendsLibraryFunction(checker *shimchecker.Checker, t *shimchecker.Type, seen []*shimast.Symbol) bool {
  symbol := t.Symbol()
  if symbol == nil || slices.Contains(seen, symbol) {
    return false
  }
  if shimast.SymbolNameOf(symbol) == "Function" && checker.IsLibSymbolForHoverVerbosity(symbol) {
    return true
  }
  declared := checker.GetDeclaredTypeOfSymbol(symbol)
  if declared == nil || declared.ObjectFlags()&shimchecker.ObjectFlagsClassOrInterface == 0 {
    return false
  }
  for _, base := range checker.GetBaseTypes(declared) {
    if typeExtendsLibraryFunction(checker, base, append(seen, symbol)) {
      return true
    }
  }
  return false
}

// typeIsUnsafeAny reports whether `t` carries the `any` flag — the only
// shape these unsafe-* rules flag. `unknown` is intentionally NOT
// included: it forces a narrowing assertion at the use site, which is
// the safer ergonomic the upstream rules push toward. Returns false on
// nil so an absent type silently bypasses the rule rather than firing
// on every unanalysable expression.
func typeIsUnsafeAny(t *shimchecker.Type) bool {
  if t == nil {
    return false
  }
  return t.Flags()&shimchecker.TypeFlagsAny != 0
}

func init() {
  Register(noUnsafeCall{})
}
