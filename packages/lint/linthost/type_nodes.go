// What surrounds a written type without changing it.
package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// withoutTypeParens returns the type inside the parentheses around node, and nil
// for no type.
func withoutTypeParens(node *shimast.Node) *shimast.Node {
  for node != nil && node.Kind == shimast.KindParenthesizedType {
    node = node.Type()
  }
  return node
}

// typeNodePlace returns the node that holds node, around its parentheses.
func typeNodePlace(node *shimast.Node) *shimast.Node {
  parent := node.Parent
  for parent.Kind == shimast.KindParenthesizedType {
    parent = parent.Parent
  }
  return parent
}
