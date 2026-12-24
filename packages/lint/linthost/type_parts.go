// Questions that the type-aware rules ask about a static type.
//
// A rule wants to know what a value is, not how its type is written. A type
// parameter stands for its constraint, a union matches when every member does,
// and an intersection when one part does, because its values have every part.
package linthost

import (
  "slices"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

// typeIsAlways reports whether accepts holds for every value of t. It asks
// accepts about the types that have no parts, among them a type parameter
// without a constraint.
func typeIsAlways(checker *shimchecker.Checker, t *shimchecker.Type, accepts func(*shimchecker.Type) bool) bool {
  t = typeBehindParameter(checker, t)
  flags := t.Flags()
  if flags&shimchecker.TypeFlagsUnion != 0 {
    for _, part := range t.Types() {
      if !typeIsAlways(checker, part, accepts) {
        return false
      }
    }
    return true
  }
  if flags&shimchecker.TypeFlagsIntersection != 0 {
    for _, part := range t.Types() {
      if typeIsAlways(checker, part, accepts) {
        return true
      }
    }
    return false
  }
  return accepts(t)
}

// typeBehindParameter returns the constraint of a type parameter, an indexed
// access or a conditional type, and any other type as it is.
func typeBehindParameter(checker *shimchecker.Checker, t *shimchecker.Type) *shimchecker.Type {
  if t.Flags()&shimchecker.TypeFlagsInstantiableNonPrimitive != 0 {
    if constraint := checker.GetBaseConstraintOfType(t); constraint != nil {
      return constraint
    }
  }
  return t
}

// typeIsAlwaysOf is typeIsAlways for a set of flags.
func typeIsAlwaysOf(checker *shimchecker.Checker, t *shimchecker.Type, wanted shimchecker.TypeFlags) bool {
  return typeIsAlways(checker, t, func(part *shimchecker.Type) bool { return part.Flags()&wanted != 0 })
}

// typeFlagsOpen are the types that say nothing about their values. A rule that
// passes them stays quiet in generic helpers and at untyped boundaries.
const typeFlagsOpen = shimchecker.TypeFlagsAny | shimchecker.TypeFlagsUnknown |
  shimchecker.TypeFlagsNever | shimchecker.TypeFlagsInstantiableNonPrimitive

// typeIsString reports whether every value of t is a string.
func typeIsString(checker *shimchecker.Checker, t *shimchecker.Type) bool {
  return typeIsAlwaysOf(checker, t, shimchecker.TypeFlagsStringLike)
}

// typeDeclares reports whether t has a member called name once `null` and
// `undefined` are left out. The `lib` of a project decides which methods the
// built-in types have, and a rule must not advise one that is missing.
func typeDeclares(checker *shimchecker.Checker, t *shimchecker.Type, name string) bool {
  return checker.GetPropertyOfType(checker.GetNonNullableType(t), name) != nil
}

// typeDescends reports whether accepts holds for every value of t, by its own
// type or by one that it inherits from. The checker drops a base type that
// leads back to its heir, so the walk ends.
func typeDescends(checker *shimchecker.Checker, t *shimchecker.Type, accepts func(*shimchecker.Type) bool) bool {
  return typeIsAlways(checker, t, func(part *shimchecker.Type) bool {
    if accepts(part) {
      return true
    }
    if !typeIsInstance(part) {
      return false
    }
    bases := checker.GetBaseTypes(checker.GetDeclaredTypeOfSymbol(part.Symbol()))
    return slices.ContainsFunc(bases, func(base *shimchecker.Type) bool {
      return typeDescends(checker, base, accepts)
    })
  })
}

// typeIsInstance reports whether t is what a class or an interface declares.
// `typeof C` has the symbol of the class too, but is its constructor.
func typeIsInstance(t *shimchecker.Type) bool {
  return t.Symbol() != nil && t.ObjectFlags()&(shimchecker.ObjectFlagsClassOrInterface|shimchecker.ObjectFlagsReference) != 0
}

// typeIsLibraryInstance reports whether t itself is one of the library types
// called names. A type of the project may have the same name.
func typeIsLibraryInstance(checker *shimchecker.Checker, t *shimchecker.Type, names ...string) bool {
  return typeIsInstance(t) && slices.Contains(names, shimast.SymbolNameOf(t.Symbol())) &&
    checker.IsLibSymbolForHoverVerbosity(t.Symbol())
}

// typesAreSame reports whether a and b are one type, or two declarations of the
// same members under one name. Assignability both ways holds for different types
// as well: `any` and everything, `{}` and `{ a?: string }`. The printed type
// tells most of them apart. It is cut when it is long, though, and two modules
// can give one name to different types, so the checker compares what is left.
func typesAreSame(checker *shimchecker.Checker, a, b *shimchecker.Type) bool {
  return a == b || checker.IsTypeAssignableTo(a, b) && checker.IsTypeAssignableTo(b, a) &&
    checker.TypeToString(a) == checker.TypeToString(b) &&
    shimchecker.Checker_isTypeIdenticalTo(checker, a, b)
}
