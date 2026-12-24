// unicorn/no-unreadable-iife: an IIFE whose arrow has a body in parentheses,
// `(bar => (bar ? bar.baz : baz))(getBar())`, puts three pairs of
// parentheses side by side that mean the function, its value and its call.
// The rule asks authors to give the arrow a block body or a name.
//
// AST-only: visit `KindCallExpression`, accept when the callee is a
// `KindParenthesizedExpression` wrapping a `KindArrowFunction` whose body is a
// `KindParenthesizedExpression`, and report that body. An arrow with a block
// or any other concise body, such as `(() => f())()`, reads in one pass.
//
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/no-unreadable-iife.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornNoUnreadableIIFE struct{}

func (unicornNoUnreadableIIFE) Name() string { return "unicorn/no-unreadable-iife" }
func (unicornNoUnreadableIIFE) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (unicornNoUnreadableIIFE) Check(ctx *Context, node *shimast.Node) {
  callee := stripParens(node.Expression())
  if callee.Kind != shimast.KindArrowFunction || callee.Body() == nil ||
    callee.Body().Kind != shimast.KindParenthesizedExpression {
    return
  }
  ctx.Report(callee.Body(), "Avoid an IIFE whose arrow has a body in parentheses — use a block body or name the function.")
}

func init() {
  Register(unicornNoUnreadableIIFE{})
}
