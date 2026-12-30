// unicorn/prefer-spread: `[...items]` copies and joins arrays in one form, where
// `Array.from(items)`, `items.concat(others)`, `items.slice()`,
// `items.toSpliced()` and `text.split("")` are five.
//
// The names of the methods decide, as upstream, so a string with `concat` or
// `slice` is reported too. A receiver that the source shows to be no array
// passes `concat`: a text, a sum, the result of `join()` and a name in the case
// of a class. `slice` ignores the names that usually hold binary data.
//
// Unlike upstream, a receiver in an optional chain passes: `a?.b.concat(c)` may
// be `undefined`, which a spread refuses.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-spread.md
package linthost

import (
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type unicornPreferSpread struct{}

func (unicornPreferSpread) Name() string { return "unicorn/prefer-spread" }
func (unicornPreferSpread) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (unicornPreferSpread) Check(ctx *Context, node *shimast.Node) {
  callee := stripParens(node.Expression())
  if callee.Kind != shimast.KindPropertyAccessExpression || node.AsCallExpression().QuestionDotToken != nil {
    return
  }
  object, arguments := callee.Expression(), node.Arguments()
  if callee.Flags&shimast.NodeFlagsOptionalChain != 0 || object.Kind == shimast.KindSuperKeyword ||
    touchesSyntaxError(ctx.File, node) || slices.ContainsFunc(arguments, unicornIsMissing) {
    return
  }
  method := identifierText(callee.Name())
  if method == "concat" {
    if kind := staticKindOf(ctx, object); (kind == unknownKind || kind == arrayKind) && !unicornIsNoArrayByName(object) {
      ctx.Report(callee.Name(), "Prefer the spread operator over `Array#concat(…)`.")
    }
    return
  }
  if len(arguments) > 1 || slices.ContainsFunc(arguments, unicornIsSpread) {
    return
  }
  isLiteral := stripParens(object).Kind == shimast.KindArrayLiteralExpression
  switch {
  case method == "from" && len(arguments) == 1:
    if stripParens(arguments[0]).Kind != shimast.KindObjectLiteralExpression && readsGlobalMember(ctx, callee, "Array", "from") {
      ctx.Report(node, "Prefer the spread operator over `Array.from(…)`.")
    }
  case method == "slice" && !isLiteral && !unicornIsBinaryData(object):
    if len(arguments) == 0 || stripParens(arguments[0]).Kind == shimast.KindNumericLiteral && numericLiteralText(stripParens(arguments[0])) == "0" {
      ctx.Report(callee.Name(), "Prefer the spread operator over `Array#slice()`.")
    }
  case method == "toSpliced" && !isLiteral && len(arguments) == 0:
    ctx.Report(callee.Name(), "Prefer the spread operator over `Array#toSpliced()`.")
  case method == "split" && len(arguments) == 1:
    separator, kind := stripParens(arguments[0]), staticKindOf(ctx, object)
    if separator.Kind == shimast.KindStringLiteral && stringLiteralText(separator) == "" && (kind == unknownKind || kind == textKind) {
      ctx.Report(callee.Name(), "Prefer the spread operator over `String#split('')`.")
    }
  }
}

// unicornIsMissing reports whether argument is the gap in `f(, a)`, which the
// parser accepts.
func unicornIsMissing(argument *shimast.Node) bool {
  return argument.Kind == shimast.KindOmittedExpression
}

func unicornIsSpread(argument *shimast.Node) bool { return argument.Kind == shimast.KindSpreadElement }

// unicornIsBinaryData reports whether node has a `slice` that a spread cannot
// replace: a new buffer or typed array, or a name that usually holds one.
func unicornIsBinaryData(node *shimast.Node) bool {
  node = stripParens(node)
  if node.Kind == shimast.KindNewExpression {
    name := identifierText(stripParens(node.Expression()))
    return (strings.HasSuffix(name, "Array") || strings.HasSuffix(name, "ArrayBuffer")) && slices.Contains(unicornNoInstanceofBuiltinsStrict, name)
  }
  return node.Kind == shimast.KindThisKeyword || slices.Contains([]string{"arrayBuffer", "blob", "buffer", "file"}, identifierText(node))
}

// unicornIsNoArrayByName reports whether node reads as something else than an
// array: `Buffer`, `x.Buffer`, or the text of `x.join(y)`.
func unicornIsNoArrayByName(node *shimast.Node) bool {
  node = stripParens(node)
  if node.Kind == shimast.KindCallExpression {
    callee := stripParens(node.Expression())
    return callee.Kind == shimast.KindPropertyAccessExpression && identifierText(callee.Name()) == "join" && len(node.Arguments()) <= 1
  }
  if node.Kind == shimast.KindPropertyAccessExpression {
    node = node.Name()
  }
  name := identifierText(node)
  return len(name) > 1 && name[0] >= 'A' && name[0] <= 'Z' && strings.ToUpper(name) != name
}

func init() {
  Register(unicornPreferSpread{})
}
