// noConfusingVoidExpression reports `void X` operator uses placed in
// positions where the surrounding context expects a value. The `void`
// operator always evaluates to `undefined`, so threading it through a
// binary expression, ternary, call argument, initializer, or `return`
// statement is almost always a confusion between the operator and the
// `void` type.
//
// Allowed positions:
//   - statement: `void x;`
//   - arrow function concise body: `() => void x`
//   - operand of an enclosing `void`: `void void x` — only the outer
//     `void` is checked; the inner one is acceptable as the `void`
//     operand of another `void`.
//   - the initializer or incrementor of a `for`, and any operand of a
//     comma but the last;
//   - a branch of a ternary or the right operand of `&&`, `||` and `??`
//     that itself stands in one of these places: `ready && void run();`
//
// This rule is AST-only — it does not consult the Checker for the
// surrounding function's return type, so `return void X` from a
// `void`-returning function is still reported. This matches the
// behavior the upstream rule produces with its
// `ignoreVoidReturningFunctions: false` default.
//
// https://typescript-eslint.io/rules/no-confusing-void-expression/
package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type noConfusingVoidExpression struct{}

func (noConfusingVoidExpression) Name() string {
  return "typescript/no-confusing-void-expression"
}
func (noConfusingVoidExpression) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindVoidExpression}
}
func (noConfusingVoidExpression) Check(ctx *Context, node *shimast.Node) {
  if isValidVoidExpressionPosition(node) {
    return
  }
  ctx.Report(node, "Placing `void` operator in a value position is confusing — use it only as a statement, an arrow concise body, or inside another `void`.")
}

// isValidVoidExpressionPosition reports whether the `void X` expression
// at `node` sits where nothing reads its value. The right operand of a
// logical operator, a branch of a ternary, the last operand of a comma and
// a parenthesized expression pass the question on to the place they stand
// in, because their value is the value of the whole.
func isValidVoidExpressionPosition(node *shimast.Node) bool {
  for node.Parent != nil {
    parent := node.Parent
    switch parent.Kind {
    case shimast.KindParenthesizedExpression:
    case shimast.KindExpressionStatement, shimast.KindVoidExpression:
      return true
    case shimast.KindArrowFunction:
      return parent.AsArrowFunction().Body == node
    case shimast.KindForStatement:
      loop := parent.AsForStatement()
      return loop.Initializer == node || loop.Incrementor == node
    case shimast.KindConditionalExpression:
      if parent.AsConditionalExpression().Condition == node {
        return false
      }
    case shimast.KindBinaryExpression:
      binary := parent.AsBinaryExpression()
      switch binary.OperatorToken.Kind {
      case shimast.KindCommaToken:
        if binary.Left == node {
          return true
        }
      case shimast.KindAmpersandAmpersandToken, shimast.KindBarBarToken, shimast.KindQuestionQuestionToken:
        if binary.Left == node {
          return false
        }
      default:
        return false
      }
    default:
      return false
    }
    node = parent
  }
  return false
}

func init() {
  Register(noConfusingVoidExpression{})
}
