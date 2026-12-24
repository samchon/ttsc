// unicorn/prefer-switch: a long `if (x === "a") {…} else if (x === "b")
// {…} else if (x === "c") {…}` ladder repeats both the discriminant and
// the equality check on every branch; `switch (x)` collapses the cascade
// into one labelled lookup and signals intent ("dispatch on the value of
// x") more directly. The cliff for the rewrite is at three branches —
// fewer than that, the if-cascade and the switch are about equally
// readable.
//
// AST-only minimum-viable port: visit `IfStatement` and only fire on
// the outermost `if` of a chain. Walk the else-chain and require THREE OR
// MORE branches, the outermost `if` included, whose condition is a
// `BinaryExpression` with `===` AND whose left operand is the same
// reference as the outermost if's left operand AND whose
// right operand is a string-or-numeric literal. The outermost `if`
// itself must satisfy the same shape. The shape constraint is
// intentionally conservative — switch can only dispatch on strict equality
// against literal labels. `==` converts its operands, and `next() === 1` calls
// once per branch where a switch calls once.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-switch.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornPreferSwitch struct{}

func (unicornPreferSwitch) Name() string { return "unicorn/prefer-switch" }
func (unicornPreferSwitch) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindIfStatement}
}
func (unicornPreferSwitch) Check(ctx *Context, node *shimast.Node) {
  // Only fire on the outermost if — if our parent is also an
  // `IfStatement` whose else-branch is `node`, this is a middle of the
  // chain and a higher-up visit will report it once.
  if node.Parent != nil && node.Parent.Kind == shimast.KindIfStatement {
    parent := node.Parent.AsIfStatement()
    if parent != nil && parent.ElseStatement == node {
      return
    }
  }
  stmt := node.AsIfStatement()
  if stmt == nil || stmt.Expression == nil {
    return
  }
  discriminant := unicornPreferSwitchDiscriminant(stmt.Expression)
  if discriminant == nil {
    return
  }
  // Count the outermost `if` plus every well-shaped `else if` that
  // compares against the same discriminant.
  branches := 1
  cur := stmt.ElseStatement
  for cur != nil && cur.Kind == shimast.KindIfStatement {
    inner := cur.AsIfStatement()
    if inner == nil || inner.Expression == nil {
      return
    }
    if !sameReferenceExpression(unicornPreferSwitchDiscriminant(inner.Expression), discriminant) {
      return
    }
    branches++
    cur = inner.ElseStatement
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
