// unicorn/prefer-dom-node-text-content: `HTMLElement#innerText` triggers
// layout, ignores hidden subtrees, and varies across engines — its
// `Node#textContent` counterpart returns the raw concatenated text of
// every descendant text node and is the supported modern shape.
//
// AST-only and identifier-text-driven: visit every
// `PropertyAccessExpression`, match the property name `innerText`, and
// fire on the property-access node. An object pattern reads the property too, as
// `{ innerText }` or `{ innerText: text }`, and there the rule reports the key.
// The receiver is not type-checked; the legacy property name is the signal the
// rule discourages.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-dom-node-text-content.md
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type unicornPreferDomNodeTextContent struct{}

func (unicornPreferDomNodeTextContent) Name() string {
  return "unicorn/prefer-dom-node-text-content"
}
func (unicornPreferDomNodeTextContent) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindPropertyAccessExpression, shimast.KindBindingElement,
    shimast.KindPropertyAssignment, shimast.KindShorthandPropertyAssignment,
  }
}
func (unicornPreferDomNodeTextContent) Check(ctx *Context, node *shimast.Node) {
  reported, name := node, node.Name()
  switch node.Kind {
  case shimast.KindBindingElement:
    element := node.AsBindingElement()
    if element.DotDotDotToken != nil || node.Parent.Kind != shimast.KindObjectBindingPattern {
      return
    }
    if element.PropertyName != nil {
      name = element.PropertyName
    }
    reported = name
  case shimast.KindPropertyAssignment, shimast.KindShorthandPropertyAssignment:
    reported = name
  }
  if identifierText(name) != "innerText" {
    return
  }
  // An object literal reads the property only as the target of an assignment.
  if reported == name && node.Kind != shimast.KindBindingElement && !isDestructuringAssignmentTarget(node.Parent) {
    return
  }
  ctx.Report(reported, "Prefer `Node#textContent` over `HTMLElement#innerText`.")
}

func init() {
  Register(unicornPreferDomNodeTextContent{})
}
