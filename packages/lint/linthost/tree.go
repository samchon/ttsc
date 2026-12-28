// Which node lies inside another one, and what a subtree or a block holds.
package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// nodeHolds reports whether inner is node or lies inside it. It compares places
// in the text, so both nodes must belong to one file.
func nodeHolds(node, inner *shimast.Node) bool {
  return node.Pos() <= inner.Pos() && inner.End() <= node.End()
}

// treeHolds reports whether inner is node or a descendant of it. It climbs from
// inner, so it also answers for a declaration of another file, where nodeHolds
// would compare the places of two texts. Nothing lies inside nil.
func treeHolds(node, inner *shimast.Node) bool {
  for current := inner; current != nil; current = current.Parent {
    if current == node {
      return true
    }
  }
  return false
}

// containsNode reports whether match accepts node or a node inside it. It stops
// at the first one.
func containsNode(node *shimast.Node, match func(*shimast.Node) bool) bool {
  if node == nil {
    return false
  }
  var search func(*shimast.Node) bool
  search = func(child *shimast.Node) bool {
    return child != nil && !isJSDocGraft(child) && (match(child) || child.ForEachChild(search))
  }
  return match(node) || node.ForEachChild(search)
}

// containsCall reports whether match accepts a call inside node, or node itself.
func containsCall(node *shimast.Node, match func(*shimast.CallExpression) bool) bool {
  return containsNode(node, func(child *shimast.Node) bool {
    return child.Kind == shimast.KindCallExpression && match(child.AsCallExpression())
  })
}

// parentStatements returns the statements of a block, a module block or a file,
// and nil for any other node.
func parentStatements(parent *shimast.Node) []*shimast.Node {
  if parent == nil {
    return nil
  }
  switch parent.Kind {
  case shimast.KindBlock, shimast.KindSourceFile, shimast.KindModuleBlock:
    return containerMembers(parent)
  }
  return nil
}

// isAwaitUsingDeclarationList reports whether node is the list of an
// `await using` declaration.
func isAwaitUsingDeclarationList(node *shimast.Node) bool {
  return node != nil && node.Kind == shimast.KindVariableDeclarationList &&
    shimast.GetCombinedNodeFlags(node)&shimast.NodeFlagsBlockScoped == shimast.NodeFlagsAwaitUsing
}
