// The parts of a JSX element, as the rules of several plugins read them. What a
// value or a missing attribute means stays with each plugin.
package linthost

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// jsxOpening returns the node that holds the tag and the attributes of an
// element, and its children. The node is nil for one that is no element, and the
// children are nil for an element that closes itself and for a bare opening tag.
func jsxOpening(node *shimast.Node) (opening *shimast.Node, children *shimast.NodeList) {
  if node == nil {
    return nil, nil
  }
  switch node.Kind {
  case shimast.KindJsxElement:
    element := node.AsJsxElement()
    return element.OpeningElement, element.Children
  case shimast.KindJsxSelfClosingElement, shimast.KindJsxOpeningElement:
    return node, nil
  }
  return nil, nil
}

// isDOMTagName reports whether a name starts in lowercase, as an element of the
// DOM does and a component does not. The compiler's IsIntrinsicJsxName also takes
// a name with a dash, which the plugins read as a component.
func isDOMTagName(name string) bool {
  return name != "" && name[0] >= 'a' && name[0] <= 'z'
}

// componentOfTag returns the name that an opening tag looks up in its scope: A
// for `<A>` and for `<A.B>`. It returns nil for an element of the DOM, for `this`
// and for a tag with a namespace, which look up none.
func componentOfTag(opening *shimast.Node) *shimast.Node {
  tag := opening.TagName()
  if isDOMTagName(identifierText(tag)) {
    return nil
  }
  for tag.Kind == shimast.KindPropertyAccessExpression {
    tag = tag.Expression()
  }
  if identifierText(tag) == "" {
    return nil
  }
  return tag
}

// jsxAttributes returns the attributes and the spreads of an opening tag. A
// spread is no JsxAttribute, and AsJsxAttribute panics on it.
func jsxAttributes(opening *shimast.Node) []*shimast.Node {
  if opening == nil {
    return nil
  }
  return opening.Attributes().Properties()
}

// jsxAttrName returns the name of an attribute as it is written, with its
// namespace.
func jsxAttrName(name *shimast.Node) string {
  if name.Kind == shimast.KindJsxNamespacedName {
    return identifierText(name.AsJsxNamespacedName().Namespace) + ":" + identifierText(name.Name())
  }
  return identifierText(name)
}

// jsxAttributeValue returns the string of an attribute or the expression in its
// braces, and nil for an attribute with neither.
func jsxAttributeValue(attribute *shimast.Node) *shimast.Node {
  value := attribute.AsJsxAttribute().Initializer
  if value != nil && value.Kind == shimast.KindJsxExpression {
    return value.AsJsxExpression().Expression
  }
  return value
}

// jsxMeaningfulChildren returns the children that contribute rendered output.
// Blank text and an expression container without an expression are left out.
func jsxMeaningfulChildren(children *shimast.NodeList) []*shimast.Node {
  if children == nil {
    return nil
  }
  out := make([]*shimast.Node, 0, len(children.Nodes))
  for _, child := range children.Nodes {
    switch child.Kind {
    case shimast.KindJsxText:
      if strings.TrimSpace(child.AsJsxText().Text) == "" {
        continue
      }
    case shimast.KindJsxExpression:
      if child.AsJsxExpression().Expression == nil {
        continue
      }
    }
    out = append(out, child)
  }
  return out
}

// isJSXTagName reports whether node is the tag of an element or a part of one
// such as `<a.b>`. ESTree represents them as JSXIdentifier and
// JSXMemberExpression rather than as Identifier and MemberExpression.
func isJSXTagName(node *shimast.Node) bool {
  current := node
  for current.Parent.Kind == shimast.KindPropertyAccessExpression {
    current = current.Parent
  }
  switch current.Parent.Kind {
  case shimast.KindJsxOpeningElement,
    shimast.KindJsxSelfClosingElement,
    shimast.KindJsxClosingElement:
    return current.Parent.TagName() == current
  default:
    return false
  }
}
