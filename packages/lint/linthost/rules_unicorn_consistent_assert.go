// unicorn/consistent-assert: the function that `node:assert` exports checks a
// value for truth, and so does its member `ok`. Beside `assert.strictEqual` and
// the other named checks, `assert.ok(value)` says what the bare `assert(value)`
// leaves to the reader, so the rule asks for the named form.
//
// Each call whose callee is an import of that function is reported on the name,
// and the fix adds `.ok`. The function is the default export of `node:assert`
// and `node:assert/strict`, and the `strict` export of the former. A namespace
// import and a type-only import are not the function, and the string name in
// `import { "strict" as a }` is left out as upstream does.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/consistent-assert.md
package linthost

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type unicornConsistentAssert struct{}

func (unicornConsistentAssert) Name() string { return "unicorn/consistent-assert" }
func (unicornConsistentAssert) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (unicornConsistentAssert) Check(ctx *Context, node *shimast.Node) {
  callee := stripParens(node.AsCallExpression().Expression)
  if callee.Kind != shimast.KindIdentifier || !isAssertFunctionImport(lexicalScopesOf(ctx, callee).bindingOf(callee)) {
    return
  }
  name := identifierText(callee)
  ctx.ReportFix(callee, "Prefer `"+name+".ok(…)` over `"+name+"(…)`.",
    TextEdit{Pos: callee.End(), End: callee.End(), Text: ".ok"})
}

// isAssertFunctionImport reports whether binding is an import of the function
// that `node:assert` exports.
func isAssertFunctionImport(binding *lexicalBinding) bool {
  if binding == nil {
    return false
  }
  exported := "default"
  switch binding.declaration.Kind {
  case shimast.KindImportClause:
  case shimast.KindImportSpecifier:
    imported := binding.declaration.PropertyNameOrName()
    if imported.Kind != shimast.KindIdentifier {
      return false
    }
    exported = identifierText(imported)
  default:
    return false
  }
  switch strings.TrimPrefix(importedModulePath(binding.declaration).module, "node:") {
  case "assert":
    return exported == "default" || exported == "strict"
  case "assert/strict":
    return exported == "default"
  }
  return false
}

func init() {
  Register(unicornConsistentAssert{})
}
