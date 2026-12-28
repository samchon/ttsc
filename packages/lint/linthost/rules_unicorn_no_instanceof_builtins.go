// unicorn/no-instanceof-builtins: `x instanceof Array` fails for an array of
// another realm, as one from an iframe or a `vm` context, and no primitive is
// an instance of its wrapper, so `x instanceof String` is false for a text.
// `Array.isArray(x)` and `typeof x` answer both.
//
// The rule reads each `instanceof` whose right operand is one name. The default
// strategy `loose` takes `Array`, `Function` and the wrappers of the
// primitives, the names that have such an answer. The strategy `strict` adds
// the other built-in constructors, `include` adds names, and `exclude` removes
// them. A name of the built-in lists counts while the file declares no value of
// that name itself; upstream reads the text alone.
//
// `Array`, `Function` and, by `useErrorIsError`, `Error` are fixed. A wrapper
// gets a suggestion, because `new String("a")` is an instance that `typeof`
// calls an object.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-instanceof-builtins.md
package linthost

import (
  "encoding/json"
  "errors"
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// unicornNoInstanceofBuiltinsLoose maps each constructor of the default
// strategy to the `typeof` of its values. An array has a predicate instead.
var unicornNoInstanceofBuiltinsLoose = map[string]string{
  "Array":    "",
  "Function": "function",
  "String":   "string",
  "Number":   "number",
  "Boolean":  "boolean",
  "BigInt":   "bigint",
  "Symbol":   "symbol",
}

var unicornNoInstanceofBuiltinsStrict = []string{
  "Error", "EvalError", "RangeError", "ReferenceError", "SyntaxError", "TypeError", "URIError", "AggregateError", "SuppressedError",
  "Map", "Set", "WeakMap", "WeakRef", "WeakSet",
  "ArrayBuffer", "SharedArrayBuffer", "DataView",
  "Int8Array", "Uint8Array", "Uint8ClampedArray", "Int16Array", "Uint16Array", "Int32Array", "Uint32Array",
  "Float16Array", "Float32Array", "Float64Array", "BigInt64Array", "BigUint64Array",
  "Object", "RegExp", "Date", "Promise", "Proxy", "FinalizationRegistry",
}

type unicornNoInstanceofBuiltinsOptions struct {
  strict          bool
  useErrorIsError bool
  include         []string
  exclude         []string
}

type unicornNoInstanceofBuiltins struct{ optionsRule }

var unicornNoInstanceofBuiltinsOptionsCache = newRuleOptionsCache(func(raw json.RawMessage) (unicornNoInstanceofBuiltinsOptions, error) {
  options := unicornNoInstanceofBuiltinsOptions{}
  err := readRuleObject(raw, map[string]func(json.RawMessage) error{
    "useErrorIsError": booleanOption(&options.useErrorIsError),
    "include":         textListOption(&options.include),
    "exclude":         textListOption(&options.exclude),
    "strategy": func(value json.RawMessage) error {
      var strategy string
      if textOption(&strategy)(value) != nil || strategy != "loose" && strategy != "strict" {
        return errors.New(`"loose" or "strict"`)
      }
      options.strict = strategy == "strict"
      return nil
    },
  })
  return options, err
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
  options, err := unicornNoInstanceofBuiltinsOptionsCache.getForContext(ctx)
  if err != nil || name == "" || slices.Contains(options.exclude, name) {
    return
  }
  kind, isLoose := unicornNoInstanceofBuiltinsLoose[name]
  isErrorCheck := name == "Error" && options.useErrorIsError
  isBuiltin := isLoose || isErrorCheck || options.strict && slices.Contains(unicornNoInstanceofBuiltinsStrict, name)
  if isBuiltin && !namesGlobal(ctx, constructor) {
    isBuiltin, isLoose, isErrorCheck = false, false, false
  }
  if !isBuiltin && !slices.Contains(options.include, name) {
    return
  }

  const message = "Avoid using `instanceof` for type checking as it can lead to unreliable results."
  src := ctx.File.Text()
  rightStart, rightEnd := tokenRange(ctx.File, binary.Right)
  if !isLoose && !isErrorCheck || touchesSyntaxError(ctx.File, node) || hasCommentBetween(src, rightStart, rightEnd) {
    ctx.Report(node, message)
    return
  }
  switch {
  case name == "Array":
    ctx.ReportFix(node, message, unicornNoInstanceofBuiltinsCall(ctx, node, "Array.isArray"))
  case isErrorCheck:
    ctx.ReportFix(node, message, unicornNoInstanceofBuiltinsCall(ctx, node, "Error.isError"))
  case name == "Function":
    ctx.ReportFix(node, message, unicornNoInstanceofBuiltinsTypeof(ctx, node, kind))
  default:
    ctx.ReportSuggestion(node, message, "Switch to `typeof … === '"+kind+"'`.",
      unicornNoInstanceofBuiltinsTypeof(ctx, node, kind))
  }
}

// unicornNoInstanceofBuiltinsParts returns the left operand of node and the
// texts around its operator.
func unicornNoInstanceofBuiltinsParts(ctx *Context, node *shimast.Node) (left, before, after string) {
  src, binary := ctx.File.Text(), node.AsBinaryExpression()
  leftStart, leftEnd := tokenRange(ctx.File, binary.Left)
  operatorStart, operatorEnd := tokenRange(ctx.File, binary.OperatorToken)
  rightStart, _ := tokenRange(ctx.File, binary.Right)
  return src[leftStart:leftEnd], src[leftEnd:operatorStart], src[operatorEnd:rightStart]
}

// unicornNoInstanceofBuiltinsCall hands the left operand to a predicate.
// Comments around the operator follow the call.
func unicornNoInstanceofBuiltinsCall(ctx *Context, node *shimast.Node, predicate string) TextEdit {
  left, before, after := unicornNoInstanceofBuiltinsParts(ctx, node)
  text := predicate + "(" + left + ")"
  if strings.TrimSpace(before+after) != "" {
    text += before + after
  }
  return unicornNoInstanceofBuiltinsEdit(ctx, node, text)
}

// unicornNoInstanceofBuiltinsTypeof compares the `typeof` of the left operand.
func unicornNoInstanceofBuiltinsTypeof(ctx *Context, node *shimast.Node, kind string) TextEdit {
  left, before, after := unicornNoInstanceofBuiltinsParts(ctx, node)
  if shimast.GetExpressionPrecedence(node.AsBinaryExpression().Left) < shimast.OperatorPrecedenceUnary {
    left = "(" + left + ")"
  }
  text := "typeof " + left + before + "===" + after + "'" + kind + "'"
  if needsParensAt(node, shimast.OperatorPrecedenceEquality) {
    text = "(" + text + ")"
  }
  return unicornNoInstanceofBuiltinsEdit(ctx, node, text)
}

func unicornNoInstanceofBuiltinsEdit(ctx *Context, node *shimast.Node, text string) TextEdit {
  start, end := tokenRange(ctx.File, node)
  return TextEdit{Pos: start, End: end, Text: spliceText(ctx.File.Text(), start, end, text)}
}

func init() {
  Register(unicornNoInstanceofBuiltins{})
}
