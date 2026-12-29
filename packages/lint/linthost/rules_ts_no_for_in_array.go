// typescript/no-for-in-array: `for (const k in arr)` iterates the
// enumerable property NAMES of `arr` — including inherited members and any
// custom properties someone has attached to `Array.prototype` — and yields
// them as strings, not as numeric indices. The author almost always meant
// `for...of` (values) or a plain index loop (numeric keys). typescript-eslint:
// https://typescript-eslint.io/rules/no-for-in-array/
package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

// noForInArray fires on `for (... in <expr>)` when the Checker reports that
// `<expr>` is an array, a tuple or another list with numeric keys and a
// `length`, such as a typed array, `arguments` or a string. A union like
// `number[] | string[]` is still a list because every constituent is.
type noForInArray struct{}

func (noForInArray) Name() string { return "typescript/no-for-in-array" }
func (noForInArray) NeedsTypeChecker() bool {
  return true
}
func (noForInArray) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindForInStatement}
}
func (noForInArray) Check(ctx *Context, node *shimast.Node) {
  t := typeBehindParameter(ctx.Checker, ctx.Checker.GetTypeAtLocation(node.Expression()))
  // `for...in` runs no pass over `null` and `undefined`.
  if typeIsAlways(ctx.Checker, ctx.Checker.GetNonNullableType(t), func(part *shimchecker.Type) bool {
    return noForInArrayIsList(ctx.Checker, part, node)
  }) {
    ctx.Report(node, "Iterating an array with `for...in` yields enumerable property names (as strings), including inherited members. Use `for...of`, `forEach`, or an indexed `for` loop instead.")
  }
}

// noForInArrayIsList reports whether t is an array, a tuple or a type with
// numeric keys and a numeric `length`.
func noForInArrayIsList(checker *shimchecker.Checker, t *shimchecker.Type, loop *shimast.Node) bool {
  if shimchecker.Checker_isArrayType(checker, t) || shimchecker.IsTupleType(t) {
    return true
  }
  if checker.GetNumberIndexType(t) == nil {
    return false
  }
  length := checker.GetPropertyOfType(t, "length")
  return length != nil && typeIsAlwaysOf(checker, checker.GetTypeOfSymbolAtLocation(length, loop), shimchecker.TypeFlagsNumberLike)
}

// noForInArrayIsArrayLike reports whether t is provably an array or tuple.
// A union is array-like when every constituent except `null` and `undefined`
// is, because a rule that asks for lists has nothing to say about those two. An intersection is
// array-like when one part is, and a type parameter when its constraint is.
// `any` / `unknown` / `never` are intentionally NOT treated as array-like —
// they leak from generic helpers and would explode the false-positive volume
// on otherwise legitimate uses of a genuinely-keyed object.
func noForInArrayIsArrayLike(checker *shimchecker.Checker, t *shimchecker.Type) bool {
  t = typeBehindParameter(checker, t)
  flags := t.Flags()
  if flags&shimchecker.TypeFlagsUnion != 0 {
    found := false
    for _, part := range t.Types() {
      if part.Flags()&(shimchecker.TypeFlagsNull|shimchecker.TypeFlagsUndefined) != 0 {
        continue
      }
      if !noForInArrayIsArrayLike(checker, part) {
        return false
      }
      found = true
    }
    return found
  }
  if flags&shimchecker.TypeFlagsIntersection != 0 {
    for _, part := range t.Types() {
      if noForInArrayIsArrayLike(checker, part) {
        return true
      }
    }
    return false
  }
  return shimchecker.Checker_isArrayType(checker, t) || shimchecker.IsTupleType(t)
}

func init() {
  Register(noForInArray{})
}
