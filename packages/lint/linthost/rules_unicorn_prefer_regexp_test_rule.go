// unicorn/prefer-regexp-test reports match/exec calls when their result is
// consumed only for truthiness. This is report-only review advice: global
// String#match resets lastIndex, while RegExp#test uses its current value;
// custom methods and symbol hooks can also make a replacement observable.
//
// AST-only: if/loop/ternary conditions and ! are boolean consumers. Parentheses
// and &&/|| chains must reach such a consumer; assignments and returns can
// retain captures. ?? distinguishes null from false and is excluded.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-regexp-test.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornPreferRegexpTest struct{}

func (unicornPreferRegexpTest) Name() string { return "unicorn/prefer-regexp-test" }
func (unicornPreferRegexpTest) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (unicornPreferRegexpTest) Check(ctx *Context, node *shimast.Node) {
  call := node.AsCallExpression()
  if call == nil || call.Expression == nil ||
    call.Expression.Kind != shimast.KindPropertyAccessExpression {
    return
  }
  access := call.Expression.AsPropertyAccessExpression()
  if access == nil {
    return
  }
  switch identifierText(access.Name()) {
  case "match", "exec":
  default:
    return
  }
  if !unicornExpressionHasBooleanConsumer(node) {
    return
  }
  ctx.Report(node, "Consider `RegExp#test()` in this boolean context after verifying method identity and preserving global/sticky `lastIndex` behavior.")
}

// unicornExpressionHasBooleanConsumer reports whether `node` sits in
// a position that consumes only its truthiness: the condition of an
// `if`, loop or ternary, the operand of `!`, or a parenthesized &&/|| chain
// ultimately consumed by one of those positions. Nullishness is not truthiness.
func unicornExpressionHasBooleanConsumer(node *shimast.Node) bool {
  for parent := node.Parent; parent != nil; parent = node.Parent {
    if parent.Kind == shimast.KindBinaryExpression {
      switch parent.AsBinaryExpression().OperatorToken.Kind {
      case shimast.KindAmpersandAmpersandToken, shimast.KindBarBarToken:
      default:
        return false
      }
    } else if parent.Kind != shimast.KindParenthesizedExpression {
      break
    }
    node = parent
  }
  return isInBooleanContext(node)
}

func init() {
  Register(unicornPreferRegexpTest{})
}
