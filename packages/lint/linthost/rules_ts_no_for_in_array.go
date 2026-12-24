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
// `<expr>` is an array or tuple type. A union like `number[] | string[]` is
// still array-like because every constituent is.
type noForInArray struct{}

func (noForInArray) Name() string { return "typescript/no-for-in-array" }
func (noForInArray) NeedsTypeChecker() bool {
  return true
}
func (noForInArray) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindForInStatement}
}
func (noForInArray) Check(ctx *Context, node *shimast.Node) {
  if noForInArrayIsArrayLike(ctx.Checker, ctx.Checker.GetTypeAtLocation(node.Expression())) {
    ctx.Report(node, "Iterating an array with `for...in` yields enumerable property names (as strings), including inherited members. Use `for...of`, `forEach`, or an indexed `for` loop instead.")
  }
}

// noForInArrayIsArrayLike reports whether t is provably an array or tuple.
// A union is array-like when every constituent except `null` and `undefined`
// is, because `for...in` runs no pass over those two. An intersection is
// array-like when one part is, and a type parameter when its constraint is.
// `any` / `unknown` / `never` are intentionally NOT treated as array-like —
// they leak from generic helpers and would explode the false-positive volume
// on otherwise legitimate `for...in` over a genuinely-keyed object.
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
