package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

// noConsole: forbid `console.*`. This implementation models the default
// rule shape and flags every read of a console member, called or not.
// A console the file imports or declares is another object.
// https://eslint.org/docs/latest/rules/no-console
type noConsole struct{}

func (noConsole) Name() string { return "no-console" }
func (noConsole) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindPropertyAccessExpression, shimast.KindElementAccessExpression}
}
func (noConsole) Check(ctx *Context, node *shimast.Node) {
  object := stripParens(node.Expression())
  if identifierText(object) == "console" && namesGlobal(ctx, object) {
    ctx.Report(node, "Unexpected console statement.")
  }
}

func init() {
  Register(noConsole{})
}
