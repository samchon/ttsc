// typescript/no-unsafe-return: returning `any` leaks it past the function.
// Callers see the declared shape, or an `any` nobody wrote, lose every
// downstream type check on the value, and the bug that introduced the `any`
// migrates to whichever site reads the result. typescript-eslint:
// https://typescript-eslint.io/rules/no-unsafe-return/
//
// Type-aware. Without a Checker we cannot tell `any` apart from a
// concrete shape, so Context.Checker == nil short-circuits the visit
// the same way `no-floating-promises` and `restrict-plus-operands` do.
//
// The rule judges the value of each `return` and of each arrow function without
// a block by what the function promises: its written return type, or that of the
// function type its place expects.
//
//   - `any` may be returned where `any`, `unknown` or `void` is promised, which
//     advertise the same looseness, and nowhere else. A function that promises
//     nothing would infer the `any`.
//   - `any[]` may be returned as such or as `unknown[]`.
//   - `Set<any>` is no `Set<string>`, as in `no-unsafe-assignment`.
//
// An async function promises what its Promise holds.
package linthost

import (
  "slices"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

type noUnsafeReturn struct{}

func (noUnsafeReturn) Name() string { return "typescript/no-unsafe-return" }
func (noUnsafeReturn) NeedsTypeChecker() bool {
  return true
}
func (noUnsafeReturn) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindReturnStatement, shimast.KindArrowFunction}
}
func (noUnsafeReturn) Check(ctx *Context, node *shimast.Node) {
  if ctx.Checker == nil {
    return
  }
  fn, value := node, node.Body()
  if node.Kind == shimast.KindReturnStatement {
    fn, value = nearestFunction(node), node.AsReturnStatement().Expression
  } else if value != nil && value.Kind == shimast.KindBlock {
    return
  }
  if fn == nil || value == nil {
    return
  }
  returned := ctx.Checker.GetTypeAtLocation(stripParens(value))
  promised := noUnsafeReturnPromisedTypes(ctx.Checker, fn)
  if hasAsyncModifier(fn) {
    returned = noUnsafeReturnAwaitedType(ctx.Checker, returned)
    var awaited []*shimchecker.Type
    for _, t := range promised {
      if t == nil {
        awaited = append(awaited, nil)
      }
      for _, part := range promiseUnionParts(t) {
        awaited = append(awaited, noUnsafeReturnAwaitedType(ctx.Checker, part))
      }
    }
    promised = awaited
  }
  if returned == nil {
    return
  }
  switch {
  case typeIsUnsafeAny(returned):
    if !slices.ContainsFunc(promised, noUnsafeReturnIsLoose) {
      ctx.Report(value, "Unsafe return of `any` value from a function that does not promise `any` or `unknown`. The `any` leaks past the type boundary and disables downstream type checks.")
    }
  case noUnsafeAssignmentIsAnyArray(ctx.Checker, returned):
    if !slices.ContainsFunc(promised, func(t *shimchecker.Type) bool {
      return noUnsafeReturnIsLooseList(ctx.Checker, t)
    }) {
      ctx.Report(value, "Unsafe return of an `any[]` value from a function that does not promise `any[]` or `unknown[]`. The `any` leaks past the type boundary and disables downstream type checks.")
    }
  default:
    var pair *noUnsafeAssignmentTypePair
    for _, t := range promised {
      pair = noUnsafeAssignmentCompareTypes(ctx.Checker, returned, t, stripParens(value), map[*shimchecker.Type]map[*shimchecker.Type]struct{}{})
      if pair == nil {
        return
      }
    }
    if pair != nil {
      ctx.Report(value, "Unsafe return of type `"+ctx.Checker.TypeToString(pair.sender)+"` from a function that promises `"+ctx.Checker.TypeToString(pair.receiver)+"`.")
    }
  }
}

// noUnsafeReturnPromisedTypes returns the types that fn has to return: the one
// written on it, or else those of the function types that its place expects. It
// returns none for a function whose own values decide, and nil for a type that
// is not known.
func noUnsafeReturnPromisedTypes(checker *shimchecker.Checker, fn *shimast.Node) []*shimchecker.Type {
  var signatures []*shimchecker.Signature
  if fn.Type() != nil {
    signatures = append(signatures, checker.GetSignatureFromDeclaration(fn))
  } else if fn.Kind == shimast.KindArrowFunction || fn.Kind == shimast.KindFunctionExpression {
    for _, part := range promiseUnionParts(checker.GetContextualType(fn, 0)) {
      signatures = append(signatures, checker.GetSignaturesOfType(part, shimchecker.SignatureKindCall)...)
    }
  }
  generator := requireAwaitIsAsyncGenerator(fn)
  var promised []*shimchecker.Type
  for _, signature := range signatures {
    if signature == nil {
      continue
    }
    t := checker.GetReturnTypeOfSignature(signature)
    if generator {
      // `Generator<Yield, Return, Next>` holds what the function returns. Any
      // other type says nothing about it, which nil stands for.
      var arguments []*shimchecker.Type
      if noUnsafeAssignmentIsTypeReference(t) {
        arguments = checker.GetTypeArguments(t)
      }
      t = nil
      if len(arguments) > 1 {
        t = arguments[1]
      }
    }
    promised = append(promised, t)
  }
  return promised
}

// noUnsafeReturnAwaitedType returns what the Promise t holds, and any other type
// as it is.
func noUnsafeReturnAwaitedType(checker *shimchecker.Checker, t *shimchecker.Type) *shimchecker.Type {
  for t != nil && noUnsafeAssignmentIsTypeReference(t) && isNativePromiseInstanceLike(checker, t) {
    arguments := checker.GetTypeArguments(t)
    if len(arguments) != 1 || arguments[0] == t {
      break
    }
    t = arguments[0]
  }
  return t
}

// noUnsafeReturnIsLoose reports whether t promises nothing about the value:
// `any`, `unknown`, `void`, or a union or intersection with one of them.
func noUnsafeReturnIsLoose(t *shimchecker.Type) bool {
  if t == nil {
    return true
  }
  flags := t.Flags()
  if flags&(shimchecker.TypeFlagsUnion|shimchecker.TypeFlagsIntersection) != 0 {
    return slices.ContainsFunc(t.Types(), noUnsafeReturnIsLoose)
  }
  return flags&(shimchecker.TypeFlagsAny|shimchecker.TypeFlagsUnknown|shimchecker.TypeFlagsVoid) != 0
}

// noUnsafeReturnIsLooseList reports whether t takes a list without a claim about
// its elements.
func noUnsafeReturnIsLooseList(checker *shimchecker.Checker, t *shimchecker.Type) bool {
  return noUnsafeReturnIsLoose(t) || slices.ContainsFunc(promiseUnionParts(t), func(part *shimchecker.Type) bool {
    element := checker.GetElementTypeOfArrayType(part)
    return element != nil && noUnsafeReturnIsLoose(element)
  })
}

func init() {
  Register(noUnsafeReturn{})
}
