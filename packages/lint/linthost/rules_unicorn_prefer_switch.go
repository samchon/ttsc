// unicorn/prefer-switch: a long `if (x === "a") {…} else if (x === "b")
// {…} else if (x === "c") {…}` ladder repeats both the discriminant and
// the equality check on every branch; `switch (x)` collapses the cascade
// into one labelled lookup and signals intent ("dispatch on the value of
// x") more directly. The cliff for the rewrite is at three branches —
// fewer than that, the if-cascade and the switch are about equally
// readable.
//
// AST-only: visit `IfStatement` and only fire on the first `if` of a run. A
// run is THREE OR MORE successive branches of an else-chain whose condition is a
// `BinaryExpression` with `===`, whose left operand is the same reference
// and whose right operand is a string-or-numeric literal. Branches with other
// conditions may stand before and after the run. `==` converts its operands, and
// `next() === 1` calls once per branch where a switch calls once. A condition
// joined by `||` and a literal on the left end the run.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-switch.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornPreferSwitch struct{}

func (unicornPreferSwitch) Name() string { return "unicorn/prefer-switch" }
func (unicornPreferSwitch) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindIfStatement}
}
func (unicornPreferSwitch) Check(ctx *Context, node *shimast.Node) {
  stmt := node.AsIfStatement()
  discriminant := unicornPreferSwitchDiscriminant(stmt.Expression)
  if discriminant == nil {
    return
  }
  if node.Parent.Kind == shimast.KindIfStatement {
    parent := node.Parent.AsIfStatement()
    if parent.ElseStatement == node && sameReferenceExpression(unicornPreferSwitchDiscriminant(parent.Expression), discriminant) {
      // The run began above and is counted there.
      return
    }
  }
  branches := 1
  for next := stmt.ElseStatement; next != nil && next.Kind == shimast.KindIfStatement; branches++ {
    branch := next.AsIfStatement()
    if !sameReferenceExpression(unicornPreferSwitchDiscriminant(branch.Expression), discriminant) {
      break
    }
    next = branch.ElseStatement
  }
  if branches >= 3 {
    ctx.Report(node, "Three or more `if` / `else if` branches comparing the same value should be a `switch`.")
  }
}

// unicornPreferSwitchDiscriminant returns the left operand of a `===`
// comparison against a string-or-numeric literal, or nil for any other shape.
func unicornPreferSwitchDiscriminant(expr *shimast.Node) *shimast.Node {
  expr = stripParens(expr)
  if expr.Kind != shimast.KindBinaryExpression {
    return nil
  }
  comparison := expr.AsBinaryExpression()
  if comparison.OperatorToken.Kind != shimast.KindEqualsEqualsEqualsToken {
    return nil
  }
  switch stripParens(comparison.Right).Kind {
  case shimast.KindStringLiteral, shimast.KindNumericLiteral:
    return comparison.Left
  }
  return nil
}

func init() {
  Register(unicornPreferSwitch{})
}
