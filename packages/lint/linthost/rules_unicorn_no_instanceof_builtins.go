// unicorn/no-instanceof-builtins: `x instanceof Array` fails for an array of
// another realm, as one from an iframe or a `vm` context, and no primitive is
// an instance of its wrapper, so `x instanceof String` is false for a text.
// `Array.isArray(x)` and `typeof x` answer both.
//
// The rule reads each `instanceof` whose right operand is one name. The default
// strategy `loose` takes `Array`, `Function` and the wrappers of the
// primitives, the names that have such an answer. The strategy `strict` adds
// the other built-in constructors. A name counts while the file declares no
// value of that name itself; upstream reads the text alone.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-instanceof-builtins.md
package linthost

import (
  "encoding/json"
  "errors"
  "slices"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

var unicornNoInstanceofBuiltinsLoose = []string{"Array", "Function", "String", "Number", "Boolean", "BigInt", "Symbol"}

var unicornNoInstanceofBuiltinsStrict = []string{
  "Error", "EvalError", "RangeError", "ReferenceError", "SyntaxError", "TypeError", "URIError", "AggregateError", "SuppressedError",
  "Map", "Set", "WeakMap", "WeakRef", "WeakSet",
  "ArrayBuffer", "SharedArrayBuffer", "DataView",
  "Int8Array", "Uint8Array", "Uint8ClampedArray", "Int16Array", "Uint16Array", "Int32Array", "Uint32Array",
  "Float16Array", "Float32Array", "Float64Array", "BigInt64Array", "BigUint64Array",
  "Object", "RegExp", "Date", "Promise", "Proxy", "FinalizationRegistry",
}

type unicornNoInstanceofBuiltins struct{ optionsRule }

var unicornNoInstanceofBuiltinsOptionsCache = newRuleOptionsCache(func(raw json.RawMessage) (isStrict bool, err error) {
  err = readRuleObject(raw, map[string]func(json.RawMessage) error{
    "strategy": func(value json.RawMessage) error {
      var strategy string
      if textOption(&strategy)(value) != nil || strategy != "loose" && strategy != "strict" {
        return errors.New(`"loose" or "strict"`)
      }
      isStrict = strategy == "strict"
      return nil
    },
  })
  return isStrict, err
})

func (unicornNoInstanceofBuiltins) Name() string { return "unicorn/no-instanceof-builtins" }
func (unicornNoInstanceofBuiltins) ValidateOptions(raw json.RawMessage) error {
  _, err := unicornNoInstanceofBuiltinsOptionsCache.get(raw)
  return err
}
func (unicornNoInstanceofBuiltins) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindBinaryExpression}
}
func (unicornNoInstanceofBuiltins) Check(ctx *Context, node *shimast.Node) {
  binary := node.AsBinaryExpression()
  if binary.OperatorToken.Kind != shimast.KindInstanceOfKeyword {
    return
  }
  constructor := stripParens(binary.Right)
  name := identifierText(constructor)
  isStrict, err := unicornNoInstanceofBuiltinsOptionsCache.getForContext(ctx)
  if err != nil || !slices.Contains(unicornNoInstanceofBuiltinsLoose, name) && !(isStrict && slices.Contains(unicornNoInstanceofBuiltinsStrict, name)) ||
    !namesGlobal(ctx, constructor) {
    return
  }
  ctx.Report(node, "Avoid using `instanceof` for type checking as it can lead to unreliable results.")
}

func init() {
  Register(unicornNoInstanceofBuiltins{})
}
