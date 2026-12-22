// unicorn/no-lonely-if: `if (a) { if (b) { … } }` is `if (a && b) { … }`. The
// rule reports an `if` without `else` that is the only statement in the
// then-branch of an `if` without `else`, with or without a block around it.
//
// An `if` alone in an `else` block belongs to the core `no-lonely-if` rule.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/no-lonely-if.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornNoLonelyIf struct{}

func (unicornNoLonelyIf) Name() string           { return "unicorn/no-lonely-if" }
func (unicornNoLonelyIf) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindIfStatement} }
func (unicornNoLonelyIf) Check(ctx *Context, node *shimast.Node) {
  if node.AsIfStatement().ElseStatement != nil {
    return
  }
  branch := node
  if node.Parent.Kind == shimast.KindBlock && len(node.Parent.Statements()) == 1 {
    branch = node.Parent
  }
  if branch.Parent == nil || branch.Parent.Kind != shimast.KindIfStatement {
    return
  }
  outer := branch.Parent.AsIfStatement()
  if outer.ThenStatement == branch && outer.ElseStatement == nil {
    ctx.Report(node, "Join this condition to the outer `if` with `&&`; the inner `if` is its only statement.")
  }
}

func init() {
  Register(unicornNoLonelyIf{})
}
