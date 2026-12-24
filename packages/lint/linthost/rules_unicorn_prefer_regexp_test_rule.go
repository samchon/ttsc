// unicorn/prefer-regexp-test reports match/exec calls when their result is
// consumed only for truthiness. This is report-only review advice: global
// String#match resets lastIndex, while RegExp#test uses its current value;
// custom methods and symbol hooks can also make a replacement observable.
//
// AST-only: if/loop/ternary conditions and ! are boolean consumers. Parentheses
// and &&/|| chains must reach such a consumer; assignments and returns can
// retain captures. ?? distinguishes null from false and is excluded. A call
// written with ?. or without exactly one argument has no test counterpart.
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
  // `test` takes one text and always runs.
  arguments := node.Arguments()
  if len(arguments) != 1 || arguments[0].Kind == shimast.KindSpreadElement ||
    hasQuestionDot(node) || hasQuestionDot(call.Expression) {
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
  return isInBooleanContext(unicornLogicalChainAround(node))
}

// unicornLogicalChainAround climbs the parentheses and the &&/|| chains around
// node. It returns the outermost of them, or node.
func unicornLogicalChainAround(node *shimast.Node) *shimast.Node {
  for parent := node.Parent; parent != nil; parent = parent.Parent {
    switch parent.Kind {
    case shimast.KindParenthesizedExpression:
    case shimast.KindBinaryExpression:
      operator := parent.AsBinaryExpression().OperatorToken.Kind
      if operator != shimast.KindAmpersandAmpersandToken && operator != shimast.KindBarBarToken {
        return node
      }
    default:
      return node
    }
    node = parent
  }
  return node
}

func init() {
  Register(unicornPreferRegexpTest{})
}
