// unicorn/prefer-structured-clone: `JSON.parse(JSON.stringify(x))` is
// the historical deep-clone idiom. It silently drops everything JSON
// cannot round-trip — `Date`, `Map`, `Set`, typed arrays, cyclic
// references — and re-allocates a large intermediate string. The
// platform-native `structuredClone(x)` handles every transferable type,
// supports cycles, and avoids the string round-trip entirely.
//
// AST-only: visit each `CallExpression`, match `JSON.parse(arg)` whose
// single `arg` is itself a `JSON.stringify(x)` call with no replacer. Both
// gates lock the receiver to the global `JSON`. `_.cloneDeep(x)` and
// `lodash.cloneDeep(x)` are found by these names.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-structured-clone.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornPreferStructuredClone struct{}

func (unicornPreferStructuredClone) Name() string {
  return "unicorn/prefer-structured-clone"
}
func (unicornPreferStructuredClone) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (unicornPreferStructuredClone) Check(ctx *Context, node *shimast.Node) {
  if receiver, method, ok := propertyAccessParts(node.Expression()); ok && method == "cloneDeep" {
    arguments := node.Arguments()
    if name := identifierText(stripParens(receiver)); (name == "_" || name == "lodash") && len(arguments) == 1 &&
      arguments[0].Kind != shimast.KindSpreadElement && !mayCallNothing(node) {
      ctx.Report(node, "Prefer `structuredClone(x)` over `_.cloneDeep(x)`.")
    }
    return
  }
  text := plainJSONArgument(ctx, node, "parse")
  if text == nil || plainJSONArgument(ctx, text, "stringify") == nil {
    return
  }
  ctx.Report(node, "Prefer `structuredClone(x)` over `JSON.parse(JSON.stringify(x))`.")
}

// mayCallNothing reports whether a `?.` of the call or of its member may give
// `undefined` without a call.
func mayCallNothing(call *shimast.Node) bool {
  return hasQuestionDot(call) || hasQuestionDot(stripParens(call.Expression()))
}

// plainJSONArgument returns the argument of `JSON.<method>(argument)` on the
// global `JSON`, or nil. A second argument, which is a reviver, a replacer or an
// indentation, changes the result, so such a call has none, nor has one that
// spreads its arguments or may not run.
func plainJSONArgument(ctx *Context, node *shimast.Node, method string) *shimast.Node {
  node = stripParens(node)
  if node == nil || node.Kind != shimast.KindCallExpression || mayCallNothing(node) {
    return nil
  }
  callee := stripParens(node.Expression())
  if callee.Kind != shimast.KindPropertyAccessExpression || identifierText(callee.Name()) != method {
    return nil
  }
  receiver := stripParens(callee.Expression())
  if identifierText(receiver) != "JSON" || !namesGlobal(ctx, receiver) {
    return nil
  }
  arguments := node.Arguments()
  if len(arguments) != 1 || arguments[0].Kind == shimast.KindSpreadElement {
    return nil
  }
  return arguments[0]
}

func init() {
  Register(unicornPreferStructuredClone{})
}
