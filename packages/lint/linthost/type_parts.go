// Questions that the type-aware rules ask about a static type.
//
// A rule wants to know what a value is, not how its type is written. A type
// parameter stands for its constraint, a union matches when every member does,
// and an intersection when one part does, because its values have every part.
package linthost

import (
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

// typeIsAlways reports whether accepts holds for every value of t. It asks
// accepts about the types that have no parts, among them a type parameter
// without a constraint.
func typeIsAlways(checker *shimchecker.Checker, t *shimchecker.Type, accepts func(*shimchecker.Type) bool) bool {
  if checker == nil || t == nil {
    return false
  }
  t = typeBehindParameter(checker, t)
  flags := t.Flags()
  if flags&shimchecker.TypeFlagsUnion != 0 {
    parts := t.Types()
    for _, part := range parts {
      if !typeIsAlways(checker, part, accepts) {
        return false
      }
    }
    return len(parts) != 0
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
  if checker == nil || t == nil {
    return false
  }
  t = checker.GetNonNullableType(t)
  return t != nil && checker.GetPropertyOfType(t, name) != nil
}

// typesAreSame reports whether a and b are one type. Assignability both ways
// holds for different types as well: `any` and everything, `{}` and
// `{ a?: string }`. The printed type tells them apart.
func typesAreSame(checker *shimchecker.Checker, a, b *shimchecker.Type) bool {
  if a == nil || b == nil {
    return false
  }
  return a == b || checker.IsTypeAssignableTo(a, b) && checker.IsTypeAssignableTo(b, a) &&
    checker.TypeToString(a) == checker.TypeToString(b)
}
