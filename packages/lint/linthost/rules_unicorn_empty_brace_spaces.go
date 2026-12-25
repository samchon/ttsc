// unicorn/empty-brace-spaces: an empty block `{ }`, empty object
// literal `{ }` or empty class body `{ }` written with whitespace between the
// braces wastes a column of source for no semantic effect. The canonical empty
// form is `{}`.
//
// AST-only: visit `Block`, `ObjectLiteralExpression` and both classes. The match
// fires when the node is empty (zero statements / properties / members) AND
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
  return []shimast.Kind{
    shimast.KindBlock, shimast.KindObjectLiteralExpression,
    shimast.KindClassDeclaration, shimast.KindClassExpression,
  }
}
func (unicornEmptyBraceSpaces) Check(ctx *Context, node *shimast.Node) {
  var list *shimast.NodeList
  switch node.Kind {
  case shimast.KindBlock:
    list = node.AsBlock().Statements
  case shimast.KindObjectLiteralExpression:
    list = node.AsObjectLiteralExpression().Properties
  default:
    list = node.MemberList()
  }
  if list == nil || len(list.Nodes) > 0 {
    return
  }
  // The list begins right behind its `{`. A broken file may have no such brace,
  // and an unfinished one at its end has no closing brace.
  src, start, end := ctx.File.Text(), list.Pos()-1, node.End()
  if start < 0 || start >= end || src[start] != '{' {
    return
  }
  inside, closed := strings.CutSuffix(src[start+1:end], "}")
  if closed && inside != "" && strings.TrimSpace(inside) == "" {
    ctx.ReportRange(start, end, "Empty braces shouldn't contain whitespace.")
  }
}

func init() {
  Register(unicornEmptyBraceSpaces{})
}
