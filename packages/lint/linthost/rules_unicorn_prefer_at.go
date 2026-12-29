// unicorn/prefer-at: `arr[arr.length - 1]` is the legacy spelling of
// "last element". ES2022 introduced `Array#at(-N)` (and `String#at(-N)`)
// which lets you reach for the same value from the tail without
// repeating the receiver and the subtraction. The rule pushes authors
// toward the built-in.
//
// AST-only. The rule reports
//
//   - `x[x.length - N]` and `x.charAt(x.length - N)`. The receiver of `.length`
//     must be structurally equivalent to the indexed one; otherwise recommending
//     `.at(-N)` would change which index is selected. The shared reference
//     comparator ignores runtime-neutral TypeScript wrappers while rejecting
//     effectful repeated expressions.
//   - the one element taken from a slice that starts at a negative index:
//     `x.slice(-1)[0]`, `.shift()` or `.pop()`, and `x.slice(-3, end)[0]` or
//     `.shift()`. `.pop()` takes the same element only from a slice of one, as
//     `x.slice(-3, -2)` is.
//   - `_.last(x)`, by the usual names of lodash and underscore.
//
// An assignment, an update and a `delete` pass, since `.at()` only reads. So do
// `arguments` and the lists of the DOM, which have no such method.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-at.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornPreferAt struct{}

func (unicornPreferAt) Name() string { return "unicorn/prefer-at" }
func (unicornPreferAt) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindElementAccessExpression, shimast.KindCallExpression}
}
func (unicornPreferAt) Check(ctx *Context, node *shimast.Node) {
  if node.Kind == shimast.KindElementAccessExpression {
    receiver, index := node.Expression(), stripParens(node.AsElementAccessExpression().ArgumentExpression)
    if target, _ := outsideWrappers(node); index == nil || isWrittenReference(target) {
      return
    }
    if unicornCountsFromLengthOf(receiver, index) && !unicornPreferAtHasNoAt(receiver) {
      ctx.Report(node, "Prefer `Array#at(-N)` / `String#at(-N)` over `arr[arr.length - N]`.")
    } else if unicornPreferIncludesIsZero(index) && !hasQuestionDot(node) && unicornSlicesFromTheEnd(receiver, false) {
      ctx.Report(node, "Prefer `.at(-N)` over one element of `.slice(-N)`.")
    }
    return
  }
  arguments := node.Arguments()
  receiver, method, ok := propertyAccessParts(node.Expression())
  if !ok || hasQuestionDot(node) {
    return
  }
  switch method {
  case "charAt":
    if len(arguments) == 1 && unicornCountsFromLengthOf(receiver, stripParens(arguments[0])) {
      ctx.Report(node, "Prefer `String#at(-N)` over `text.charAt(text.length - N)`.")
    }
  case "shift", "pop":
    if len(arguments) == 0 && !hasQuestionDot(stripParens(node.Expression())) && unicornSlicesFromTheEnd(receiver, method == "pop") {
      ctx.Report(node, "Prefer `.at(-N)` over one element of `.slice(-N)`.")
    }
  case "last":
    if len(arguments) == 1 && arguments[0].Kind != shimast.KindSpreadElement && unicornNamesLodash(receiver) &&
      !unicornPreferAtHasNoAt(arguments[0]) {
      ctx.Report(node, "Prefer `.at(-1)` over `_.last(...)`.")
    }
  }
}

// unicornSlicesFromTheEnd reports whether node is a `slice` that starts at a
// negative index and whose first element, or last one, is the one there.
func unicornSlicesFromTheEnd(node *shimast.Node, last bool) bool {
  node = stripParens(node)
  if node.Kind != shimast.KindCallExpression || hasQuestionDot(node) {
    return false
  }
  _, method, ok := propertyAccessParts(node.Expression())
  arguments := node.Arguments()
  if !ok || method != "slice" || len(arguments) == 0 || len(arguments) > 2 {
    return false
  }
  start, negative := unicornNegativeInteger(arguments[0])
  if !negative {
    return false
  }
  if len(arguments) == 1 {
    return start == 1
  }
  if !last {
    return true
  }
  end, negative := unicornNegativeInteger(arguments[1])
  return negative && end == start-1
}

// unicornPreferAtHasNoAt reports whether an indexed value is by its spelling one
// of the lists without an `at` method: `arguments`, a `NodeList` or an
// `HTMLCollection`. A call that returns such a list never gets here, because the
// index has to repeat the receiver.
func unicornPreferAtHasNoAt(receiver *shimast.Node) bool {
  receiver = unwrapReferenceExpression(receiver)
  if identifierText(receiver) == "arguments" {
    return true
  }
  if receiver.Kind != shimast.KindPropertyAccessExpression {
    return false
  }
  name := identifierText(receiver.Name())
  return name == "childNodes" || name == "children"
}

// unicornPreferAtIsPositiveInteger reports whether `text` is the literal
// form of a positive integer (>= 1). Leading zeros are accepted because
// the JS scanner already normalized them; the only rejections are the
// empty string, plain `0`, and anything containing a non-digit (decimals,
// `e`-notation, hex, bigint suffix).
func unicornPreferAtIsPositiveInteger(text string) bool {
  if text == "" || text == "0" {
    return false
  }
  for i := 0; i < len(text); i++ {
    c := text[i]
    if c < '0' || c > '9' {
      return false
    }
  }
  return true
}

func init() {
  Register(unicornPreferAt{})
}
