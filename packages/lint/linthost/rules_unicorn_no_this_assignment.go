// unicorn/no-this-assignment: capturing `this` into a local variable —
// the classic `const self = this;` / `var that = this;` — was a workaround
// before arrow functions existed. Modern callers should close over the
// outer `this` with an arrow function instead so the binding cannot drift
// or be reassigned.
//
// AST-only: fire on a variable declaration and on a plain assignment whose
// target is a name and whose value (after stripping parentheses and type
// assertions, so `const self = (this);` also matches) is
// `KindThisKeyword`. The diagnostic anchors on the declaration or
// assignment so reporters surface the whole `name = this`. A pattern,
// `const { a } = this`, copies members and is left alone.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/no-this-assignment.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornNoThisAssignment struct{}

func (unicornNoThisAssignment) Name() string { return "unicorn/no-this-assignment" }
func (unicornNoThisAssignment) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindVariableDeclaration, shimast.KindBinaryExpression}
}
func (unicornNoThisAssignment) Check(ctx *Context, node *shimast.Node) {
  var target, value *shimast.Node
  if node.Kind == shimast.KindVariableDeclaration {
    target, value = node.Name(), node.AsVariableDeclaration().Initializer
  } else if binary := node.AsBinaryExpression(); binary.OperatorToken.Kind == shimast.KindEqualsToken {
    target, value = unwrapReferenceExpression(binary.Left), binary.Right
  }
  if value = unwrapReferenceExpression(value); value == nil || value.Kind != shimast.KindThisKeyword ||
    target.Kind != shimast.KindIdentifier {
    return
  }
  ctx.Report(node, "Don't assign `this` to a variable — capture via an arrow function instead.")
}

func init() {
  Register(unicornNoThisAssignment{})
}
