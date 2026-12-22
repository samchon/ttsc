// unicorn/catch-error-name: a `catch (err)` clause whose binding is
// anything other than `error` violates the project convention. The
// stylistic point is that readers should see `catch (error)` and
// immediately know the binding is the thrown value — bespoke names
// like `e`, `err`, or `exception` create one-character variance for
// no semantic gain.
//
// AST-only: visit each `CatchClause`, skip clauses with no binding
// (optional catch-binding) and clauses whose binding is a destructuring
// pattern (out of scope — the rule cannot rename a pattern in place).
// When the binding identifier text does not end in `error` or `Error`,
// report on the identifier node so the diagnostic underlines the offending
// name. `_` is accepted for a parameter the block does not use.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/catch-error-name.md
package linthost

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type unicornCatchErrorName struct{}

func (unicornCatchErrorName) Name() string { return "unicorn/catch-error-name" }
func (unicornCatchErrorName) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCatchClause}
}
func (unicornCatchErrorName) Check(ctx *Context, node *shimast.Node) {
  catch := node.AsCatchClause()
  if catch == nil || catch.VariableDeclaration == nil {
    return
  }
  binding := catch.VariableDeclaration.Name()
  if binding == nil {
    return
  }
  // Destructuring (object/array binding pattern) is out of scope.
  if binding.Kind != shimast.KindIdentifier {
    return
  }
  name := identifierText(binding)
  // `parseError` says more, and `error_` keeps clear of an outer `error`.
  if stem := strings.TrimRight(name, "_"); strings.HasSuffix(stem, "error") || strings.HasSuffix(stem, "Error") {
    return
  }
  if name == "_" && !unicornCatchReads(ctx, catch.Block, binding) {
    return
  }
  ctx.Report(binding, "The catch parameter should be named `error`.")
}

// unicornCatchReads reports whether block refers to the parameter binding.
func unicornCatchReads(ctx *Context, block, binding *shimast.Node) bool {
  scopes := lexicalScopesOf(ctx, block)
  read := false
  walkDescendants(block, func(node *shimast.Node) {
    if read || identifierText(node) != identifierText(binding) || !isValueReference(node) {
      return
    }
    found := scopes.bindingOf(node)
    read = found != nil && found.name == binding
  })
  return read
}

func init() {
  Register(unicornCatchErrorName{})
}
