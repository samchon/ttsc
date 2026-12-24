// unicorn/consistent-date-clone: the `Date` constructor copies a date
// directly when handed another `Date` instance, so the common
// `new Date(other.getTime())` shape adds a redundant `getTime()` hop
// that yields the same instant. The shorter `new Date(other)` form is
// the canonical clone.
//
// AST-only: visit each `NewExpression` whose callee identifier is
// `Date` and whose single argument is `<receiver>.getTime()` with no
// arguments. The receiver itself is opaque — only the call shape
// matters because any `Date`-valued expression yields the same clone
// when passed directly. An optional `date?.getTime()` passes: `undefined` gives
// an invalid date, while a `null` handed over directly gives the epoch. The
// diagnostic anchors on the new-expression.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/consistent-date-clone.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornConsistentDateClone struct{}

func (unicornConsistentDateClone) Name() string {
  return "unicorn/consistent-date-clone"
}
func (unicornConsistentDateClone) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindNewExpression}
}
func (unicornConsistentDateClone) Check(ctx *Context, node *shimast.Node) {
  ne := node.AsNewExpression()
  if ne == nil || readsGlobal(ctx, ne.Expression, "Date") == "" {
    return
  }
  if ne.Arguments == nil || len(ne.Arguments.Nodes) != 1 {
    return
  }
  arg := stripParens(ne.Arguments.Nodes[0])
  if arg == nil || arg.Kind != shimast.KindCallExpression {
    return
  }
  callee := stripParens(arg.Expression())
  if callee.Kind != shimast.KindPropertyAccessExpression || identifierText(callee.Name()) != "getTime" ||
    hasQuestionDot(callee) || hasQuestionDot(arg) || len(arg.Arguments()) != 0 {
    return
  }
  if callee.Expression().Kind == shimast.KindSuperKeyword {
    return // `super` is no value that a call can take.
  }
  ctx.Report(node, "Pass the `Date` directly to `new Date(...)` — `getTime()` is redundant.")
}

func init() {
  Register(unicornConsistentDateClone{})
}
