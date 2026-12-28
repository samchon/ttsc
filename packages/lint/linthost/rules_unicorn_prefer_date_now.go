// unicorn/prefer-date-now prefers Date.now() for a zero-argument Date
// construction used only to read its timestamp. Explicit constructor arguments
// select another instant and are retained, including spread arguments.
//
// It matches getTime/valueOf calls without arguments, Number(new Date()) and
// unary +, which it reports as a whole. BigInt(new Date()), unary - and the
// arithmetic operators - * / % ** with their assignments also turn a Date into
// its timestamp, and there it reports the construction. Binary + joins texts, so
// it passes. A Date that the file declares is left alone.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-date-now.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornPreferDateNow struct{}

func (unicornPreferDateNow) Name() string { return "unicorn/prefer-date-now" }
func (unicornPreferDateNow) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression, shimast.KindPrefixUnaryExpression, shimast.KindBinaryExpression}
}
func (unicornPreferDateNow) Check(ctx *Context, node *shimast.Node) {
  report := func(node *shimast.Node) {
    ctx.Report(node, "Prefer `Date.now()` over the timestamp of a `new Date()`.")
  }
  switch node.Kind {
  case shimast.KindCallExpression:
    if hasQuestionDot(node) {
      return
    }
    if receiver, method, ok := propertyAccessParts(node.Expression()); ok && (method == "getTime" || method == "valueOf") {
      if len(node.Arguments()) == 0 && unicornMakesCurrentDate(ctx, receiver) {
        report(node)
      }
      return
    }
    if len(node.Arguments()) != 1 || !unicornMakesCurrentDate(ctx, node.Arguments()[0]) {
      return
    }
    switch readsGlobal(ctx, node.Expression(), "Number", "BigInt") {
    case "Number":
      report(node)
    case "BigInt":
      report(stripParens(node.Arguments()[0]))
    }
  case shimast.KindPrefixUnaryExpression:
    prefix := node.AsPrefixUnaryExpression()
    switch prefix.Operator {
    case shimast.KindPlusToken:
      if unicornMakesCurrentDate(ctx, prefix.Operand) {
        report(node)
      }
    case shimast.KindMinusToken:
      if unicornMakesCurrentDate(ctx, prefix.Operand) {
        report(stripParens(prefix.Operand))
      }
    }
  case shimast.KindBinaryExpression:
    binary := node.AsBinaryExpression()
    operands := []*shimast.Node{binary.Left, binary.Right}
    switch binary.OperatorToken.Kind {
    case shimast.KindMinusToken, shimast.KindAsteriskToken, shimast.KindSlashToken,
      shimast.KindPercentToken, shimast.KindAsteriskAsteriskToken:
    case shimast.KindMinusEqualsToken, shimast.KindAsteriskEqualsToken, shimast.KindSlashEqualsToken,
      shimast.KindPercentEqualsToken, shimast.KindAsteriskAsteriskEqualsToken:
      operands = operands[1:]
    default:
      return
    }
    for _, operand := range operands {
      if unicornMakesCurrentDate(ctx, operand) {
        report(stripParens(operand))
      }
    }
  }
}

// unicornMakesCurrentDate reports whether node constructs a built-in Date
// without arguments.
func unicornMakesCurrentDate(ctx *Context, node *shimast.Node) bool {
  node = stripParens(node)
  return node.Kind == shimast.KindNewExpression && len(node.Arguments()) == 0 &&
    readsGlobal(ctx, node.Expression(), "Date") != ""
}

func init() {
  Register(unicornPreferDateNow{})
}
