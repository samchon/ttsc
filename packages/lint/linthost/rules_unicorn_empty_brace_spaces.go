// unicorn/empty-brace-spaces: an empty block `{ }` or empty object
// literal `{ }` written with whitespace between the braces wastes a
// column of source for no semantic effect. The rule collapses the two
// braces so the canonical empty form is `{}`.
//
// AST-only: visit both `Block` and `ObjectLiteralExpression`. The match
// fires when the node is empty (zero statements / zero properties) AND
// the source text between the opening `{` and closing `}` is whitespace
// alone. Braces around a comment keep it, so they are left alone. The
// check reads the source text because the AST elides inter-token space.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/empty-brace-spaces.md
package linthost

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type unicornEmptyBraceSpaces struct{}

func (unicornEmptyBraceSpaces) Name() string { return "unicorn/empty-brace-spaces" }
func (unicornEmptyBraceSpaces) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindBlock, shimast.KindObjectLiteralExpression}
}
func (unicornEmptyBraceSpaces) Check(ctx *Context, node *shimast.Node) {
  if ctx.File == nil {
    return
  }
  switch node.Kind {
  case shimast.KindBlock:
    block := node.AsBlock()
    if block == nil || block.Statements == nil || len(block.Statements.Nodes) > 0 {
      return
    }
  case shimast.KindObjectLiteralExpression:
    obj := node.AsObjectLiteralExpression()
    if obj == nil || obj.Properties == nil || len(obj.Properties.Nodes) > 0 {
      return
    }
  default:
    return
  }
  // An unfinished `{` at the end of a broken file has no closing brace.
  inside, closed := strings.CutSuffix(strings.TrimPrefix(nodeText(ctx.File, node), "{"), "}")
  if closed && inside != "" && strings.TrimSpace(inside) == "" {
    ctx.Report(node, "Empty braces shouldn't contain whitespace.")
  }
}

func init() {
  Register(unicornEmptyBraceSpaces{})
}
