// typescript/require-array-sort-compare: require an explicit comparator
// for `arr.sort()` and `arr.toSorted()`. Without a comparator, both
// methods coerce elements to strings before ordering them, so
// `[10, 2, 1].sort()` evaluates to `[1, 10, 2]` — almost never what the
// caller meant. The fix is to pass `(a, b) => a - b`-style comparator.
// An array of strings is sorted as written, so it passes, as under the default
// of upstream's `ignoreStringArrays`, and so does a tuple of strings. Upstream
// asks for one such type; here the checker also knows a union of string arrays
// as strings, and a list that may be missing (`list?.sort()`) as a list.
// typescript-eslint:
// https://typescript-eslint.io/rules/require-array-sort-compare/
package linthost

import (
  "slices"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

// requireArraySortCompare reports `<arr>.sort()` and `<arr>.toSorted()`
// when no comparator argument is supplied. Type-aware: the Checker
// confirms the receiver is an array (or tuple) so user-defined methods
// named `sort` / `toSorted` on non-array types do not trip the rule.
type requireArraySortCompare struct{}

func (requireArraySortCompare) Name() string {
  return "typescript/require-array-sort-compare"
}
func (requireArraySortCompare) NeedsTypeChecker() bool {
  return true
}
func (requireArraySortCompare) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (requireArraySortCompare) Check(ctx *Context, node *shimast.Node) {
  // Only fire when the callee reads the member `sort` or `toSorted` and the
  // call passes zero arguments.
  member, ok := referenceMemberParts(stripParens(node.Expression()))
  if !ok || member.private || member.staticKey == nil || len(node.Arguments()) != 0 {
    return
  }
  method := *member.staticKey
  if method != "sort" && method != "toSorted" {
    return
  }
  // `list?.sort()` sorts whenever there is a list.
  t := ctx.Checker.GetNonNullableType(ctx.Checker.GetTypeAtLocation(member.object))
  if !noForInArrayIsArrayLike(ctx.Checker, t) || typeIsStringArray(ctx.Checker, t) {
    return
  }
  ctx.Report(node, "Require an explicit compareFunction for `."+method+"()` — without one, elements are coerced to strings before being ordered.")
}

// typeIsStringArray reports whether every value of t is an array or a tuple
// that holds nothing but strings.
func typeIsStringArray(checker *shimchecker.Checker, t *shimchecker.Type) bool {
  return typeIsAlways(checker, t, func(part *shimchecker.Type) bool {
    return (shimchecker.Checker_isArrayType(checker, part) || shimchecker.IsTupleType(part)) &&
      !slices.ContainsFunc(checker.GetTypeArguments(part), func(element *shimchecker.Type) bool {
        return !typeIsString(checker, element)
      })
  })
}

func init() {
  Register(requireArraySortCompare{})
}
