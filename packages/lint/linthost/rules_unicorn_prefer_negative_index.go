// unicorn/prefer-negative-index prefers a tail-relative spelling for the index
// arguments of slice, subarray, splice, toSpliced, at and with. The length must
// belong to the same structural receiver; repeated calls are excluded. slice and
// subarray take two indexes, the others one. lastIndexOf's first argument is a
// search value and splice's second a count, so neither is an index candidate.
//
// This is report-only style advice under ordinary built-in method semantics.
// When N exceeds the receiver length, length - N and -N can select different
// positions. Authors must check their intended bounds; the AST rule does not
// establish array length or promise equivalent results for every positive N.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-negative-index.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornPreferNegativeIndex struct{}

func (unicornPreferNegativeIndex) Name() string { return "unicorn/prefer-negative-index" }
func (unicornPreferNegativeIndex) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (unicornPreferNegativeIndex) Check(ctx *Context, node *shimast.Node) {
  callee := node.Expression()
  if callee.Kind != shimast.KindPropertyAccessExpression {
    return
  }
  indexes := 0
  switch identifierText(callee.Name()) {
  case "slice", "subarray":
    indexes = 2
  case "splice", "toSpliced", "at", "with":
    indexes = 1
  }
  for index, argument := range node.Arguments() {
    if index >= indexes || argument.Kind == shimast.KindSpreadElement {
      return
    }
    if unicornCountsFromLengthOf(callee.Expression(), stripParens(argument)) {
      ctx.Report(stripParens(argument), "Use a negative index (`-N`) instead of `arr.length - N`.")
    }
  }
}

// unicornCountsFromLengthOf reports whether index is `receiver.length - N`.
func unicornCountsFromLengthOf(receiver, index *shimast.Node) bool {
  if index.Kind != shimast.KindBinaryExpression {
    return false
  }
  difference := index.AsBinaryExpression()
  length, offset := stripParens(difference.Left), stripParens(difference.Right)
  return difference.OperatorToken.Kind == shimast.KindMinusToken &&
    length.Kind == shimast.KindPropertyAccessExpression && identifierText(length.Name()) == "length" &&
    sameReferenceExpression(length.Expression(), receiver) &&
    offset.Kind == shimast.KindNumericLiteral && unicornPreferAtIsPositiveInteger(numericLiteralText(offset))
}

func init() {
  Register(unicornPreferNegativeIndex{})
}
