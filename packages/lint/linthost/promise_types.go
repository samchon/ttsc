// Whether a type is the Promise of the standard library or behaves like one.
package linthost

import (
  "slices"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

// isThenableAtLocation mirrors ts-api-utils' thenable predicate. A `then`
// property is valid only when one call signature accepts a first parameter
// whose apparent type is callable. Resolving both symbols at `location`
// mirrors upstream's contextual symbol lookup.
func isThenableAtLocation(checker *shimchecker.Checker, location *shimast.Node, t *shimchecker.Type) bool {
  return hasThenTaking(checker, location, t, 1)
}

// hasThenTaking reports whether a part of t has a method `then` whose first
// callbacks parameters each take a function.
func hasThenTaking(
  checker *shimchecker.Checker,
  location *shimast.Node,
  t *shimchecker.Type,
  callbacks int,
) bool {
  for _, part := range promiseUnionParts(checker.GetApparentType(t)) {
    thenProperty := checker.GetPropertyOfType(part, "then")
    if thenProperty == nil {
      continue
    }
    thenType := checker.GetTypeOfSymbolAtLocation(thenProperty, location)
    for _, thenPart := range promiseUnionParts(thenType) {
      for _, signature := range checker.GetSignaturesOfType(thenPart, shimchecker.SignatureKindCall) {
        parameters := signature.Parameters()
        if len(parameters) >= callbacks && !slices.ContainsFunc(parameters[:callbacks], func(parameter *shimast.Symbol) bool {
          return !isCallableCallbackParameter(checker, location, parameter)
        }) {
          return true
        }
      }
    }
  }
  return false
}

func isCallableCallbackParameter(
  checker *shimchecker.Checker,
  location *shimast.Node,
  parameter *shimast.Symbol,
) bool {
  callbackType := checker.GetApparentType(checker.GetTypeOfSymbolAtLocation(parameter, location))
  if declaration := shimast.SymbolValueDeclarationOf(parameter); declaration != nil {
    if parameterDeclaration := declaration.AsParameterDeclaration(); parameterDeclaration != nil && parameterDeclaration.DotDotDotToken != nil {
      callbackType = checker.GetNumberIndexType(callbackType)
      if callbackType == nil {
        return false
      }
    }
  }
  for _, part := range promiseUnionParts(callbackType) {
    if len(checker.GetSignaturesOfType(part, shimchecker.SignatureKindCall)) > 0 {
      return true
    }
  }
  return false
}

// isPromiseTypedExpression reports whether `t`, or a part of it, is a Promise or
// a thenable: its `then` takes a callback. no-floating-promises has its own
// option-aware native Promise and catchable-thenable boundary. Unlike
// classifyPromiseAwaitability, `any`, `unknown`, and `never` are no Promise,
// because they cannot prove that one is present.
func isPromiseTypedExpression(checker *shimchecker.Checker, t *shimchecker.Type) bool {
  if t.Flags()&(shimchecker.TypeFlagsUnion|shimchecker.TypeFlagsIntersection) != 0 {
    return slices.ContainsFunc(t.Types(), func(part *shimchecker.Type) bool {
      return isPromiseTypedExpression(checker, part)
    })
  }
  return checker.GetPromisedTypeOfPromise(t) != nil
}

// isNativePromiseConstructorLike reports whether every member of t is the
// constructor of the standard Promise or a type that extends it.
func isNativePromiseConstructorLike(checker *shimchecker.Checker, t *shimchecker.Type) bool {
  return libTypeSearch{checker: checker, name: "PromiseConstructor", everyMember: true}.
    accepts(t, map[*shimchecker.Type]struct{}{})
}

// isNativePromiseInstanceLike reports whether a member of t is the standard
// Promise or a type that extends it.
func isNativePromiseInstanceLike(checker *shimchecker.Checker, t *shimchecker.Type) bool {
  return libTypeSearch{checker: checker, name: "Promise"}.accepts(t, map[*shimchecker.Type]struct{}{})
}

// libTypeSearch asks whether a type is the one that the standard library calls
// name, or extends it. One part of an intersection is enough, and so is one
// member of a union unless everyMember is set.
type libTypeSearch struct {
  checker     *shimchecker.Checker
  name        string
  everyMember bool
}

// accepts answers for t. The types above it are in seen, because a base or a
// constraint can lead back to one of them.
func (s libTypeSearch) accepts(t *shimchecker.Type, seen map[*shimchecker.Type]struct{}) bool {
  // A type parameter without a valid constraint has none.
  if _, ok := seen[t]; ok || t == nil {
    return false
  }
  seen[t] = struct{}{}
  defer delete(seen, t)

  accepts := func(part *shimchecker.Type) bool { return s.accepts(part, seen) }
  flags := t.Flags()
  if flags&shimchecker.TypeFlagsUnion != 0 && s.everyMember {
    return !slices.ContainsFunc(t.Types(), func(part *shimchecker.Type) bool { return !accepts(part) })
  }
  if flags&(shimchecker.TypeFlagsUnion|shimchecker.TypeFlagsIntersection) != 0 {
    return slices.ContainsFunc(t.Types(), accepts)
  }
  if flags&shimchecker.TypeFlagsTypeParameter != 0 {
    return accepts(s.checker.GetBaseConstraintOfType(t))
  }

  symbol := t.Symbol()
  if symbol == nil {
    return false
  }
  if shimast.SymbolNameOf(symbol) == s.name && s.checker.IsLibSymbolForHoverVerbosity(symbol) {
    return true
  }
  declared := s.checker.GetDeclaredTypeOfSymbol(symbol)
  return declared.ObjectFlags()&shimchecker.ObjectFlagsClassOrInterface != 0 &&
    slices.ContainsFunc(s.checker.GetBaseTypes(declared), accepts)
}
