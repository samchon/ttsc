// unicorn/no-nested-ternary: `a ? b : c ? d : e` packs two decision
// points into one expression and forces the reader to track operator
// precedence to know which branch each value belongs to. Unlike the
// core ESLint rule of the same name, the unicorn variant allows one nested
// level when parentheses show where it starts: `a ? b : (c ? d : e)`.
//
// The innermost conditional of a chain is reported, so each chain has one
// finding.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/no-nested-ternary.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornNoNestedTernary struct{}

func (unicornNoNestedTernary) Name() string { return "unicorn/no-nested-ternary" }
func (unicornNoNestedTernary) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindConditionalExpression}
}
func (unicornNoNestedTernary) Check(ctx *Context, node *shimast.Node) {
  cond := node.AsConditionalExpression()
  for _, part := range []*shimast.Node{cond.Condition, cond.WhenTrue, cond.WhenFalse} {
    if stripParens(part).Kind == shimast.KindConditionalExpression {
      return
    }
  }
  level := 0
  for outer := node.Parent; outer != nil; outer = outer.Parent {
    if outer.Kind == shimast.KindConditionalExpression {
      level++
    } else if outer.Kind != shimast.KindParenthesizedExpression {
      break
    }
  }
  switch {
  case level > 1:
    ctx.Report(node, "Do not nest ternary expressions more than one level.")
  case level == 1 && node.Parent.Kind != shimast.KindParenthesizedExpression:
    ctx.Report(node, "Put a nested ternary expression in parentheses.")
  }
}

func init() {
  Register(unicornNoNestedTernary{})
}
