// unicorn/new-for-builtins: built-in globals split into two groups for
// constructor etiquette. Primitive wrappers (`String`, `Number`, …) must
// be called WITHOUT `new` because the wrapper-object form is a footgun
// — `new String("x") instanceof Object` is true but `"x" instanceof
// Object` is false, and the wrapper form does not unify with the
// primitive in equality comparisons. Container constructors (`Array`,
// `Error`, `Map`, …) must be called WITH `new` because the call form
// either misbehaves (`Array(3)` allocates a sparse 3-slot array) or is
// outright invalid (`Error()` still works but is style-inconsistent). A few
// built-ins, such as `Temporal.Now`, are neither.
//
// AST-only: visit both `NewExpression` and `CallExpression`. The callee is
// matched against the corresponding table, also as a member of the global object
// or of `Intl`, `Temporal` and `WebAssembly`, and reported with the inverted
// construction message. A name that the file declares or imports itself is not the
// built-in. `Object(x) === x` asks whether `x` is an object, which
// `new Object(x)` hides, so a comparison with `===` or `!==` passes. So does a
// call with `?.`, which has no form with `new`.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/new-for-builtins.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

// Primitive wrappers — `new` is wrong, call form is required.
var unicornNewForBuiltinsPrimitiveWrappers = map[string]struct{}{
  "BigInt":  {},
  "Boolean": {},
  "Number":  {},
  "String":  {},
  "Symbol":  {},
}

// Container constructors — `new` is required, call form is wrong. Note
// that `Symbol` is intentionally NOT in this list: `Symbol(...)` is the
// correct primitive-wrapper call and must not be flagged.
var unicornNewForBuiltinsContainers = map[string]struct{}{
  "AggregateError":           {},
  "Array":                    {},
  "ArrayBuffer":              {},
  "AsyncDisposableStack":     {},
  "BigInt64Array":            {},
  "BigUint64Array":           {},
  "DataView":                 {},
  "Date":                     {},
  "DisposableStack":          {},
  "Error":                    {},
  "EvalError":                {},
  "FinalizationRegistry":     {},
  "Float16Array":             {},
  "Float32Array":             {},
  "Float64Array":             {},
  "Function":                 {},
  "Int16Array":               {},
  "Int32Array":               {},
  "Int8Array":                {},
  "Intl.Collator":            {},
  "Intl.DateTimeFormat":      {},
  "Intl.DisplayNames":        {},
  "Intl.DurationFormat":      {},
  "Intl.ListFormat":          {},
  "Intl.Locale":              {},
  "Intl.NumberFormat":        {},
  "Intl.PluralRules":         {},
  "Intl.RelativeTimeFormat":  {},
  "Intl.Segmenter":           {},
  "Map":                      {},
  "Object":                   {},
  "Promise":                  {},
  "Proxy":                    {},
  "RangeError":               {},
  "ReferenceError":           {},
  "RegExp":                   {},
  "Set":                      {},
  "SharedArrayBuffer":        {},
  "SuppressedError":          {},
  "SyntaxError":              {},
  "Temporal.Duration":        {},
  "Temporal.Instant":         {},
  "Temporal.PlainDate":       {},
  "Temporal.PlainDateTime":   {},
  "Temporal.PlainMonthDay":   {},
  "Temporal.PlainTime":       {},
  "Temporal.PlainYearMonth":  {},
  "Temporal.ZonedDateTime":   {},
  "TypeError":                {},
  "URIError":                 {},
  "Uint16Array":              {},
  "Uint32Array":              {},
  "Uint8Array":               {},
  "Uint8ClampedArray":        {},
  "WeakMap":                  {},
  "WeakRef":                  {},
  "WeakSet":                  {},
  "WebAssembly.CompileError": {},
  "WebAssembly.Exception":    {},
  "WebAssembly.Global":       {},
  "WebAssembly.Instance":     {},
  "WebAssembly.LinkError":    {},
  "WebAssembly.Memory":       {},
  "WebAssembly.Module":       {},
  "WebAssembly.RuntimeError": {},
  "WebAssembly.Table":        {},
  "WebAssembly.Tag":          {},
}

// Built-ins that hold functions or a value — neither form works.
var unicornNewForBuiltinsNamespaces = map[string]struct{}{
  "Temporal.Now":      {},
  "WebAssembly":       {},
  "WebAssembly.JSTag": {},
}

type unicornNewForBuiltins struct{}

func (unicornNewForBuiltins) Name() string { return "unicorn/new-for-builtins" }
func (unicornNewForBuiltins) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindNewExpression, shimast.KindCallExpression}
}
func (unicornNewForBuiltins) Check(ctx *Context, node *shimast.Node) {
  callee := stripParens(node.Expression())
  if name := unicornBuiltinIn(ctx, callee, unicornNewForBuiltinsNamespaces); name != "" {
    ctx.Report(node, "`"+name+"` is neither a function nor a constructor.")
    return
  }
  if node.Kind == shimast.KindNewExpression {
    if name := unicornBuiltinIn(ctx, callee, unicornNewForBuiltinsPrimitiveWrappers); name != "" {
      ctx.Report(node, "Don't use `new "+name+"(...)` with a primitive wrapper like `"+name+"`.")
    }
    return
  }
  if name := unicornBuiltinIn(ctx, callee, unicornNewForBuiltinsContainers); name != "" &&
    !containsOptionalChain(node) && (name != "Object" || !unicornIsStrictlyCompared(node)) {
    ctx.Report(node, "Use `new "+name+"(...)` instead of `"+name+"(...)`.")
  }
}

// unicornBuiltinIn returns the name in names of the built-in that callee reads,
// or "". `Array` and `globalThis.Array` read `Array`, and `Intl.Collator` is a
// name of its own.
func unicornBuiltinIn(ctx *Context, callee *shimast.Node, names map[string]struct{}) string {
  member, ok := referenceMemberParts(callee)
  if !ok {
    return globalNameIn(ctx, callee, names)
  }
  if member.staticKey == nil || member.private {
    return ""
  }
  name := *member.staticKey
  if namespace := readsGlobal(ctx, member.object, "Intl", "Temporal", "WebAssembly"); namespace != "" {
    name = namespace + "." + name
  } else if !isGlobalObject(ctx, member.object, "window", "globalThis", "global", "self") {
    return ""
  }
  if _, ok := names[name]; !ok {
    return ""
  }
  return name
}

// unicornIsStrictlyCompared reports whether node is an operand of `===` or `!==`.
func unicornIsStrictlyCompared(node *shimast.Node) bool {
  parent := skipParents(node).Parent
  if parent == nil || parent.Kind != shimast.KindBinaryExpression {
    return false
  }
  operator := parent.AsBinaryExpression().OperatorToken.Kind
  return operator == shimast.KindEqualsEqualsEqualsToken || operator == shimast.KindExclamationEqualsEqualsToken
}

func init() {
  Register(unicornNewForBuiltins{})
}
