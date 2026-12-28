// unicorn/prefer-node-protocol: the `node:` prefix explicitly identifies
// a Node built-in (`import "node:fs"` / `require("node:fs")`). Bare built-in
// names such as `fs` already take priority over same-named userland packages;
// `require("node:fs")` additionally bypasses the require cache. This rule
// enforces explicit built-in spelling supported by modern Node releases.
//
// AST-only: visit imports, `export … from`, `import x = require(...)`,
// `import(...)`, the type `import("...")`, `require(...)` and
// `process.getBuiltinModule(...)`. All reduce to a
// single string-literal specifier compared against the allowlist of
// Node built-in module names; matching specifiers (without the
// `node:` prefix) fire on the literal node itself so the diagnostic
// underlines the specifier text the reader needs to change.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-node-protocol.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

// unicornPreferNodeProtocolBuiltins enumerates the bare Node built-in
// module specifiers that must be rewritten to use the `node:` prefix.
var unicornPreferNodeProtocolBuiltins = map[string]struct{}{
  "assert":              {},
  "assert/strict":       {},
  "async_hooks":         {},
  "buffer":              {},
  "child_process":       {},
  "cluster":             {},
  "console":             {},
  "constants":           {},
  "crypto":              {},
  "dgram":               {},
  "diagnostics_channel": {},
  "dns":                 {},
  "dns/promises":        {},
  "domain":              {},
  "events":              {},
  "fs":                  {},
  "fs/promises":         {},
  "http":                {},
  "http2":               {},
  "https":               {},
  "inspector":           {},
  "inspector/promises":  {},
  "module":              {},
  "net":                 {},
  "os":                  {},
  "path":                {},
  "path/posix":          {},
  "path/win32":          {},
  "perf_hooks":          {},
  "process":             {},
  "punycode":            {},
  "querystring":         {},
  "readline":            {},
  "readline/promises":   {},
  "repl":                {},
  "stream":              {},
  "stream/consumers":    {},
  "stream/promises":     {},
  "stream/web":          {},
  "string_decoder":      {},
  "sys":                 {},
  "timers":              {},
  "timers/promises":     {},
  "tls":                 {},
  "trace_events":        {},
  "tty":                 {},
  "url":                 {},
  "util":                {},
  "util/types":          {},
  "v8":                  {},
  "vm":                  {},
  "wasi":                {},
  "worker_threads":      {},
  "zlib":                {},
}

type unicornPreferNodeProtocol struct{}

func (unicornPreferNodeProtocol) Name() string { return "unicorn/prefer-node-protocol" }
func (unicornPreferNodeProtocol) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindImportDeclaration,
    shimast.KindExportDeclaration,
    shimast.KindExternalModuleReference,
    shimast.KindImportType,
    shimast.KindCallExpression,
  }
}
func (unicornPreferNodeProtocol) Check(ctx *Context, node *shimast.Node) {
  var specifier *shimast.Node
  switch node.Kind {
  case shimast.KindImportDeclaration:
    specifier = node.AsImportDeclaration().ModuleSpecifier
  case shimast.KindExportDeclaration:
    specifier = node.AsExportDeclaration().ModuleSpecifier
  case shimast.KindExternalModuleReference:
    specifier = node.Expression()
  case shimast.KindImportType:
    if argument := node.AsImportTypeNode().Argument; argument != nil && argument.Kind == shimast.KindLiteralType {
      specifier = argument.AsLiteralTypeNode().Literal
    }
  case shimast.KindCallExpression:
    arguments := node.Arguments()
    callee := node.Expression()
    if len(arguments) == 0 || callee.Kind != shimast.KindImportKeyword &&
      (len(arguments) != 1 || !readsRequire(callee) && !unicornReadsGetBuiltinModule(ctx, node)) {
      return
    }
    specifier = arguments[0]
  }
  if _, ok := unicornPreferNodeProtocolBuiltins[stringLiteralText(specifier)]; !ok {
    return
  }
  ctx.Report(specifier, "Prefer `node:` protocol when importing Node built-ins.")
}

// unicornReadsGetBuiltinModule reports whether call is
// `process.getBuiltinModule(…)`.
func unicornReadsGetBuiltinModule(ctx *Context, call *shimast.Node) bool {
  callee := stripParens(call.Expression())
  receiver, method, ok := propertyAccessParts(callee)
  return ok && method == "getBuiltinModule" && !hasQuestionDot(call) && !hasQuestionDot(callee) && readsProcess(ctx, receiver)
}

func init() {
  Register(unicornPreferNodeProtocol{})
}
