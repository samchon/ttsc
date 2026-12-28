// typescript/prefer-find: prefer `arr.find(predicate)` over the
// `arr.filter(predicate)[0]` and `arr.filter(predicate).at(0)` shapes.
// `find` short-circuits on the first match instead of materializing the
// whole filtered array, so for sufficiently large inputs it is strictly
// faster — and at every input size it expresses the intent ("get me
// the first match") more directly than reading the head of a filtered
// list. typescript-eslint:
// https://typescript-eslint.io/rules/prefer-find/
//
// Type-aware. Without a Checker the rule cannot prove the receiver of
// `filter` is array-like, so Context.Checker == nil short-circuits each
// Check to a no-op the way `no-for-in-array` and `prefer-includes` do.
// The receiver type must be a provable array or tuple — generic, `any`,
// `unknown`, and `never` pass through so generic helpers don't explode
// with false positives on user-defined `filter` methods.
package linthost

import (
  "math"
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type preferFind struct{}

func (preferFind) Name() string { return "typescript/prefer-find" }
func (preferFind) NeedsTypeChecker() bool {
  return true
}
func (preferFind) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindElementAccessExpression,
    shimast.KindCallExpression,
  }
}
func (preferFind) Check(ctx *Context, node *shimast.Node) {
  if ctx.Checker == nil {
    return
  }
  list, index, readsFirst := preferFindEntry(node)
  if list == nil {
    return
  }
  filtered := preferFindFilteredLists(list)
  if len(filtered) == 0 {
    return
  }
  value, kind, known := constantValue(ctx, index)
  if !known || !readsFirst(value, kind) {
    return
  }
  // A write replaces an entry of the filtered array, which `find` has not.
  if node.Kind == shimast.KindElementAccessExpression && isWrittenReference(skipParents(node)) {
    return
  }
  // `list?.filter(f)[0]` becomes `list?.find(f)`, so a missing list is fine.
  if slices.ContainsFunc(filtered, func(receiver *shimast.Node) bool {
    t := ctx.Checker.GetTypeAtLocation(receiver)
    return !noForInArrayIsArrayLike(ctx.Checker, t) || !typeDeclares(ctx.Checker, t, "find")
  }) {
    return
  }
  ctx.Report(node, preferFindMessage)
}

const preferFindMessage = "Prefer `.find(predicate)` over `.filter(predicate)[0]` / `.filter(predicate).at(0)` — `find` short-circuits on the first match and avoids materializing the full filtered array."

// preferFindEntry returns the list and the index of `list[index]` and
// `list.at(index)`, with the function that tells whether the value of the index
// means the first entry. As upstream, it passes over `list?.[0]` and
// `list?.at(0)`.
func preferFindEntry(node *shimast.Node) (list, index *shimast.Node, readsFirst func(value, kind string) bool) {
  if node.Kind == shimast.KindElementAccessExpression {
    if hasQuestionDot(node) {
      return nil, nil, nil
    }
    return node.Expression(), node.AsElementAccessExpression().ArgumentExpression, preferFindKeyIsZero
  }
  receiver, method, ok := memberParts(node.Expression())
  if !ok || method != "at" || len(node.Arguments()) != 1 || hasQuestionDot(stripParens(node.Expression())) {
    return nil, nil, nil
  }
  return receiver, node.Arguments()[0], preferFindTruncatesToZero
}

// preferFindKeyIsZero reports whether a value is the key "0" between brackets:
// `0`, `-0`, `0n` and `"0"`.
func preferFindKeyIsZero(value, kind string) bool {
  return value == "0" || kind == "bigint" && value == "0n"
}

// preferFindTruncatesToZero reports whether `at` takes a value for 0. It cuts the
// fraction off, and what is no number counts as 0.
func preferFindTruncatesToZero(value, kind string) bool {
  switch kind {
  case "null":
    return true
  case "boolean":
    return value == "false"
  case "bigint":
    value = strings.TrimSuffix(value, "n")
  }
  number, known := javaScriptNumberOf(value)
  return !known || math.Abs(number) < 1
}

// preferFindFilteredLists returns the objects on which node calls `filter`: one
// for a call, and one for each branch of a `?:`. It returns nothing when node may
// be something else. A call without a predicate is no filter.
func preferFindFilteredLists(node *shimast.Node) []*shimast.Node {
  node = stripParens(node)
  switch node.Kind {
  case shimast.KindBinaryExpression:
    if binary := node.AsBinaryExpression(); binary.OperatorToken.Kind == shimast.KindCommaToken {
      return preferFindFilteredLists(binary.Right)
    }
  case shimast.KindConditionalExpression:
    conditional := node.AsConditionalExpression()
    whenTrue, whenFalse := preferFindFilteredLists(conditional.WhenTrue), preferFindFilteredLists(conditional.WhenFalse)
    if len(whenTrue) != 0 && len(whenFalse) != 0 {
      return append(whenTrue, whenFalse...)
    }
  case shimast.KindCallExpression:
    if receiver, method, ok := memberParts(node.Expression()); ok && method == "filter" && len(node.Arguments()) != 0 && !hasQuestionDot(node) {
      return []*shimast.Node{receiver}
    }
  }
  return nil
}

func init() {
  Register(preferFind{})
}
