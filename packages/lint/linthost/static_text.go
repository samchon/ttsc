package linthost

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// constantValueOf returns the expression that node stands for: itself without
// parentheses, or what the `const` that it names was set to. Two constants may
// name each other, and then there is none.
func constantValueOf(ctx *Context, node *shimast.Node) *shimast.Node {
  followed := map[*shimast.Node]bool{}
  for node = stripParens(node); node != nil && node.Kind == shimast.KindIdentifier; node = stripParens(node) {
    if followed[node] {
      return nil
    }
    followed[node] = true
    initializer := constantInitializer(ctx, node)
    if initializer == nil {
      return node
    }
    node = initializer
  }
  return node
}

// staticTextOf returns the text that node evaluates to, and whether the source
// alone tells it: a string, a template whose parts are texts or numbers, or a
// constant that holds one.
func staticTextOf(ctx *Context, node *shimast.Node) (string, bool) {
  return staticTextWithin(ctx, node, nil)
}

// staticTextWithin is staticTextOf inside the templates of around.
func staticTextWithin(ctx *Context, node *shimast.Node, around []*shimast.Node) (string, bool) {
  node = constantValueOf(ctx, node)
  if node == nil {
    return "", false
  }
  switch node.Kind {
  case shimast.KindStringLiteral, shimast.KindNoSubstitutionTemplateLiteral:
    return stringLiteralText(node), true
  case shimast.KindNumericLiteral:
    return numericLiteralText(node), len(around) != 0
  case shimast.KindTemplateExpression:
  default:
    return "", false
  }
  for _, template := range around {
    if template == node {
      return "", false
    }
  }
  template, text := node.AsTemplateExpression(), strings.Builder{}
  text.WriteString(shimast.NodeText(template.Head))
  for _, span := range template.TemplateSpans.Nodes {
    part, ok := staticTextWithin(ctx, span.Expression(), append(around, node))
    if !ok {
      return "", false
    }
    text.WriteString(part)
    text.WriteString(shimast.NodeText(span.AsTemplateSpan().Literal))
  }
  return text.String(), true
}
