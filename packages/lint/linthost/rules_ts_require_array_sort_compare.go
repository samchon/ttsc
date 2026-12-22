// typescript/require-array-sort-compare: require an explicit comparator
// for `arr.sort()` and `arr.toSorted()`. Without a comparator, both
// methods coerce elements to strings before ordering them, so
// `[10, 2, 1].sort()` evaluates to `[1, 10, 2]` — almost never what the
// caller meant. The fix is to pass `(a, b) => a - b`-style comparator.
// typescript-eslint:
// https://typescript-eslint.io/rules/require-array-sort-compare/
package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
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
  if ctx.Checker == nil {
    return
  }
  call := node.AsCallExpression()
  if call == nil || call.Expression == nil {
    return
  }
  // Only fire when the callee is a property access ending in `.sort`
  // or `.toSorted` and the call passes zero arguments.
  receiver, method, ok := promisePropertyAccessParts(call.Expression)
  if !ok || (method != "sort" && method != "toSorted") {
    return
  }
  if call.Arguments != nil && len(call.Arguments.Nodes) > 0 {
    return
  }
  if receiver == nil {
    return
  }
  // `list?.sort()` sorts whenever there is a list.
  if !noForInArrayIsArrayLike(ctx.Checker, ctx.Checker.GetTypeAtLocation(receiver)) {
    return
  }
  ctx.Report(node, "Require an explicit compareFunction for `."+method+"()` — without one, elements are coerced to strings before being ordered.")
}

func init() {
  Register(requireArraySortCompare{})
}
