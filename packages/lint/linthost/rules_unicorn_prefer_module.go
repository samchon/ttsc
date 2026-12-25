// unicorn/prefer-module: ES modules are the spec-blessed module
// system and provide cross-runtime semantics that CommonJS does not.
// `require(...)` is dynamic, synchronous, and tied to Node's module
// resolver; `module`, `exports`, `__dirname` and `__filename` only exist inside
// CJS modules. The rule flags the CommonJS-only constructs so the codebase
// converges on ESM-native equivalents (`import` / `export` /
// `import.meta.dirname` / `import.meta.filename`).
//
// AST-only: visit `CallExpression` to match bare `require(...)` calls
// and visit `Identifier` to match value-position uses of `__dirname`,
// `__filename`, `module` and `exports`. A name that the file declares, such as
// the `require` of `createRequire`, is not the CommonJS one, and `.cjs` and
// `.cts` files are CommonJS by choice.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-module.md
package linthost

import (
  "path"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type unicornPreferModule struct{}

func (unicornPreferModule) Name() string { return "unicorn/prefer-module" }
func (unicornPreferModule) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression, shimast.KindIdentifier}
}
func (unicornPreferModule) Check(ctx *Context, node *shimast.Node) {
  switch node.Kind {
  case shimast.KindCallExpression:
    if !readsBareGlobal(ctx, node.Expression(), "require") {
      return
    }
  case shimast.KindIdentifier:
    switch identifierText(node) {
    case "__dirname", "__filename", "module", "exports":
    default:
      return
    }
    if !isValueReference(node) || !namesGlobal(ctx, node) {
      return
    }
  }
  // These extensions say that the file is CommonJS.
  switch strings.ToLower(path.Ext(string(ctx.File.FileName()))) {
  case ".cjs", ".cts":
    return
  }
  ctx.Report(node, "Prefer ES modules over CommonJS — use `import` / `export` / `import.meta.dirname` / `import.meta.filename`.")
}

func init() {
  Register(unicornPreferModule{})
}
