// unicorn/prefer-logical-operator-over-ternary reports `x ? x : y` and
// `!x ? y : x` by matching the condition with the branch it leads to. This style baseline does not
// establish stable reads or purity. A logical operator evaluates x once;
// the ternary can evaluate it twice. || preserves the truthiness branch,
// whereas ?? changes the handling of falsy non-nullish values. No edit is
// supplied, so authors must choose the intended evaluation and null policy.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-logical-operator-over-ternary.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornPreferLogicalOperatorOverTernary struct{}

func (unicornPreferLogicalOperatorOverTernary) Name() string {
  return "unicorn/prefer-logical-operator-over-ternary"
}
func (unicornPreferLogicalOperatorOverTernary) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindConditionalExpression}
}
func (unicornPreferLogicalOperatorOverTernary) Check(ctx *Context, node *shimast.Node) {
  cond := node.AsConditionalExpression()
  if cond == nil {
    return
  }
  // `!x ? y : x` is `x ? x : y` with its branches exchanged.
  condition, repeated := stripParens(cond.Condition), cond.WhenTrue
  same := unicornIsSameValue(ctx, condition, repeated)
  if !same && condition.Kind == shimast.KindPrefixUnaryExpression &&
    condition.AsPrefixUnaryExpression().Operator == shimast.KindExclamationToken {
    same = unicornIsSameValue(ctx, condition.AsPrefixUnaryExpression().Operand, cond.WhenFalse)
  }
  if !same {
    return
  }
  ctx.Report(node, "Consider a logical operator if evaluating the condition once and its truthiness or nullish policy are intended.")
}

// unicornIsSameValue reports whether two expressions are the same text, or the
// same reference spelled in two ways.
func unicornIsSameValue(ctx *Context, first, second *shimast.Node) bool {
  first, second = stripParens(first), stripParens(second)
  return nodeText(ctx.File, first) == nodeText(ctx.File, second) || sameReferenceExpression(first, second)
}

func init() {
  Register(unicornPreferLogicalOperatorOverTernary{})
}
