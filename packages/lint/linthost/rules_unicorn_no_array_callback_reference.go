// unicorn/no-array-callback-reference: passing a function reference
// directly to an `Array#…` iteration method silently exposes it to
// extra positional arguments. `[1,2,3].filter(isEven)` passes `isEven`
// the index and the source array as well as the element, which is fine
// for `isEven` but breaks the moment the predicate's signature grows
// optional parameters. Wrapping in an arrow that takes just the value
// pins the call shape locally.
//
// AST-only: each visited `CallExpression` is matched against a
// property-access callee whose method name is one of the iteration
// methods, and the first argument is checked for the bare-identifier
// shape. Anything more elaborate (member access, arrow, call result)
// has already named the call shape explicitly and is out of scope. So are
// the conversions that read one argument, such as `xs.filter(Boolean)`, and
// libraries whose `map` is not an array's, such as `_.map(xs, fn)`.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/no-array-callback-reference.md
package linthost

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

var unicornNoArrayCallbackReferenceMethods = map[string]struct{}{
  "every":         {},
  "filter":        {},
  "find":          {},
  "findIndex":     {},
  "findLast":      {},
  "findLastIndex": {},
  "flatMap":       {},
  "forEach":       {},
  "map":           {},
  "reduce":        {},
  "reduceRight":   {},
  "some":          {},
}

type unicornNoArrayCallbackReference struct{}

func (unicornNoArrayCallbackReference) Name() string {
  return "unicorn/no-array-callback-reference"
}
func (unicornNoArrayCallbackReference) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (unicornNoArrayCallbackReference) Check(ctx *Context, node *shimast.Node) {
  call := node.AsCallExpression()
  if call == nil || call.Expression == nil || call.Expression.Kind != shimast.KindPropertyAccessExpression {
    return
  }
  access := call.Expression.AsPropertyAccessExpression()
  if access == nil {
    return
  }
  method := identifierText(access.Name())
  if _, ok := unicornNoArrayCallbackReferenceMethods[method]; !ok {
    return
  }
  if call.Arguments == nil || len(call.Arguments.Nodes) == 0 {
    return
  }
  first := call.Arguments.Nodes[0]
  if first == nil || first.Kind != shimast.KindIdentifier || unicornIsNoFunction(first) ||
    unicornIsArrayMethodLookalike(access.Expression) || unicornIsUnaryCallback(ctx, method, first) {
    return
  }
  ctx.Report(first, "Don't pass a function reference directly to `Array#"+method+"` — wrap it in an arrow that passes only the arguments it needs.")
}

// unicornArrayMethodLookalikes are libraries whose `map` or `filter` takes the
// collection as an argument, or calls back with one of its own.
var unicornArrayMethodLookalikes = map[string]struct{}{
  "$":              {},
  "_":              {},
  "Async":          {},
  "Children":       {},
  "Promise":        {},
  "R":              {},
  "React.Children": {},
  "Vue":            {},
  "async":          {},
  "jQuery":         {},
  "lodash":         {},
  "underscore":     {},
}

// unicornIsArrayMethodLookalike reports whether receiver is such a library.
func unicornIsArrayMethodLookalike(receiver *shimast.Node) bool {
  receiver = stripParens(receiver)
  if receiver.Kind != shimast.KindIdentifier && receiver.Kind != shimast.KindPropertyAccessExpression {
    return false
  }
  _, ok := unicornArrayMethodLookalikes[strings.Join(callChain(receiver), ".")]
  return ok
}

// unicornIsUnaryCallback reports whether callback is a global function that
// reads one argument, so that the index and the array never reach it. A test
// takes `Boolean`, and `map` every conversion. `forEach` drops the result, and a
// reducer's first argument is the accumulator, so a conversion there is a
// mistake of its own.
func unicornIsUnaryCallback(ctx *Context, method string, callback *shimast.Node) bool {
  switch identifierText(callback) {
  case "Boolean":
    return method != "forEach" && method != "reduce" && method != "reduceRight" && namesGlobal(ctx, callback)
  case "String", "Number", "BigInt", "Symbol":
    return method == "map" && namesGlobal(ctx, callback)
  }
  return false
}

func init() {
  Register(unicornNoArrayCallbackReference{})
}
