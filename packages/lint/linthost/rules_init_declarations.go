// initDeclarations: `var x;` and `let x;` declarations without an
// initializer leave the binding holding `undefined` until the first
// assignment, which is almost always either a forgotten initialization
// or a deliberate-but-confusing two-step setup. Requiring the
// initializer at the declaration site makes the binding's first value
// obvious at a glance and removes one mid-block surprise.
// https://eslint.org/docs/latest/rules/init-declarations
//
// AST-only. Visits every declaration list and reports each
// `VariableDeclaration` inside that lacks an `Initializer`. `const` and
// `using` declarations are skipped — the grammar already requires `const x =
// ...`, so a `const` without an initializer is a syntax error, not a
// rule violation. An ambient declaration cannot hold an initializer. The head
// of a `for`, `for...in` or `for...of` is skipped as in ESLint: the loop itself
// gives its variables their values. The corpus runner enables the rule via its
// `expect:` annotation; the rule has no options.
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type initDeclarations struct{}

func (initDeclarations) Name() string { return "init-declarations" }
func (initDeclarations) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindVariableDeclarationList}
}
func (initDeclarations) Check(ctx *Context, node *shimast.Node) {
  list := node.AsVariableDeclarationList()
  if list == nil || list.Declarations == nil || node.Parent == nil {
    return
  }
  if node.Flags&(shimast.NodeFlagsConst|shimast.NodeFlagsUsing|shimast.NodeFlagsAmbient) != 0 ||
    ctx.File.IsDeclarationFile ||
    hasModifier(node.Parent, shimast.KindDeclareKeyword) {
    return
  }
  switch node.Parent.Kind {
  case shimast.KindForStatement, shimast.KindForInStatement, shimast.KindForOfStatement:
    return
  }
  for _, decl := range list.Declarations.Nodes {
    if decl == nil {
      continue
    }
    v := decl.AsVariableDeclaration()
    if v == nil || v.Initializer != nil {
      continue
    }
    ctx.Report(decl, "Expected variable declaration to be initialized.")
  }
}

func init() {
  Register(initDeclarations{})
}
