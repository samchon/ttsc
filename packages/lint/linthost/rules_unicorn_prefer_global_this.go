// unicorn/prefer-global-this: `window`, `self`, and `global` are
// environment-specific global aliases. Using them locks code to a
// single runtime (browser, worker, Node) and forces feature-detection
// boilerplate when the same code needs to run elsewhere. `globalThis`
// is the standardized cross-runtime alias and the canonical form for
// the same reference.
//
// AST-only: visit every `Identifier`. The rule fires only where the
// identifier reads or writes a value and no code of the file declares the
// name, so a parameter called `self` is not the global. Declared names,
// members, keys, labels and types do not stand for a value.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-global-this.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornPreferGlobalThis struct{}

func (unicornPreferGlobalThis) Name() string { return "unicorn/prefer-global-this" }
func (unicornPreferGlobalThis) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindIdentifier}
}
func (unicornPreferGlobalThis) Check(ctx *Context, node *shimast.Node) {
  switch identifierText(node) {
  case "window", "self", "global":
  default:
    return
  }
  if !isValueReference(node) || !namesGlobal(ctx, node) {
    return
  }
  ctx.Report(node, "Prefer `globalThis` over `window` / `self` / `global`.")
}

func init() {
  Register(unicornPreferGlobalThis{})
}
