// typescript/no-confusing-void-expression: a call of type `void` gives nothing to
// read. A place that takes its value, as in `const a = log()`, shows that the
// author expected one, and `return log()` makes the reader look for it.
//
// The rule reads each call, tagged template and `await` whose type is `void` or
// `undefined`. It may stand as a statement and before a comma, and there also
// behind `&&`, `||` or `??` and in a branch of a ternary. Every other place is
// reported, `void log()` among them.
// https://typescript-eslint.io/rules/no-confusing-void-expression
package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

type noConfusingVoidExpression struct{}

func (noConfusingVoidExpression) Name() string           { return "typescript/no-confusing-void-expression" }
func (noConfusingVoidExpression) NeedsTypeChecker() bool { return true }
func (noConfusingVoidExpression) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression, shimast.KindTaggedTemplateExpression, shimast.KindAwaitExpression}
}
func (noConfusingVoidExpression) Check(ctx *Context, node *shimast.Node) {
  place := placeThatReads(node)
  if place == nil || !isVoidLikeAt(ctx.Checker, node) {
    return
  }
  switch {
  case place.Kind == shimast.KindArrowFunction:
    ctx.Report(node, "Returning a void expression from an arrow function shorthand is forbidden. Please add braces to the arrow function.")
  case place.Kind != shimast.KindReturnStatement:
    ctx.Report(node, "Placing a void expression inside another expression is forbidden. Move it to its own statement instead.")
  case isLastStatementOfFunction(place):
    ctx.Report(node, "Returning a void expression from a function is forbidden. Please remove the `return` statement.")
  default:
    ctx.Report(node, "Returning a void expression from a function is forbidden. Please move it before the `return` statement.")
  }
}

// placeThatReads returns the ancestor that takes the value of node, or nil when
// none does.
func placeThatReads(node *shimast.Node) *shimast.Node {
  for {
    operand := skipParents(node)
    parent := operand.Parent
    switch parent.Kind {
    case shimast.KindExpressionStatement:
      return nil
    case shimast.KindConditionalExpression:
      if parent.AsConditionalExpression().Condition == operand {
        return parent
      }
    case shimast.KindBinaryExpression:
      binary := parent.AsBinaryExpression()
      switch operator := binary.OperatorToken.Kind; {
      case operator == shimast.KindCommaToken:
        // `b` stands before a comma in `a, b, c`, which is `(a, b), c` here.
        if binary.Left == operand || isCommaBefore(parent) {
          return nil
        }
        return parent
      case !isLogicalOperator(operator) || binary.Left == operand:
        return parent
      }
    default:
      return parent
    }
    node = parent
  }
}

// isCommaBefore reports whether node, without parentheses of its own, is the
// left side of a comma.
func isCommaBefore(node *shimast.Node) bool {
  if node.Parent.Kind != shimast.KindBinaryExpression {
    return false
  }
  binary := node.Parent.AsBinaryExpression()
  return binary.OperatorToken.Kind == shimast.KindCommaToken && binary.Left == node
}

// isVoidLikeAt reports whether the type of node, or what constrains it, is
// `void` or `undefined`.
func isVoidLikeAt(checker *shimchecker.Checker, node *shimast.Node) bool {
  t := checker.GetTypeAtLocation(node)
  if t == nil {
    return false
  }
  if constraint := checker.GetBaseConstraintOfType(t); constraint != nil {
    t = constraint
  }
  return t.Flags()&(shimchecker.TypeFlagsVoid|shimchecker.TypeFlagsUndefined) != 0
}

// isLastStatementOfFunction reports whether statement ends the body of a
// function.
func isLastStatementOfFunction(statement *shimast.Node) bool {
  block := statement.Parent
  if block.Kind != shimast.KindBlock || !isFunctionLikeKind(block.Parent) {
    return false
  }
  statements := block.Statements()
  return statements[len(statements)-1] == statement
}

func init() {
  Register(noConfusingVoidExpression{})
}
