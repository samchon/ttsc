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
      (len(arguments) != 1 || !readsRequire(callee) && !readsGetBuiltinModule(ctx, node)) {
      return
    }
    specifier = arguments[0]
  }
  if _, ok := publicNodeModules[stringLiteralText(specifier)]; !ok {
    return
  }
  ctx.Report(specifier, "Prefer `node:` protocol when importing Node built-ins.")
}

func init() {
  Register(unicornPreferNodeProtocol{})
}
