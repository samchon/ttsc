package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type fileNodesKey struct{}

// fileNodes holds every node of one file by kind, each list in preorder.
//
// The rules of a framework plugin visit the SourceFile and search the whole tree
// for one kind of node, so a file was once walked for every rule of a plugin.
type fileNodes struct {
  byKind [][]*shimast.Node
  // chains holds the dotted name of each call of byKind, once a rule asks.
  chains [][]string
}

func fileNodesOf(ctx *Context) *fileNodes {
  if cached, ok := ctx.fileValue(fileNodesKey{}); ok {
    return cached.(*fileNodes)
  }
  nodes := &fileNodes{byKind: make([][]*shimast.Node, int(shimast.KindCount))}
  walkDescendants(ctx.File.AsNode(), func(node *shimast.Node) {
    if kind := int(node.Kind); kind >= 0 && kind < len(nodes.byKind) {
      nodes.byKind[kind] = append(nodes.byKind[kind], node)
    }
  })
  ctx.setFileValue(fileNodesKey{}, nodes)
  return nodes
}

// forEachFileNode visits the nodes of one kind in the file of ctx, in the order
// walkDescendants meets them.
func forEachFileNode(ctx *Context, kind shimast.Kind, visit func(*shimast.Node)) {
  if ctx == nil || ctx.File == nil {
    return
  }
  for _, node := range fileNodesOf(ctx).byKind[kind] {
    visit(node)
  }
}

// forEachFileCall visits the calls of the file of ctx with the chain of each, as
// callChain gives it. The chain is shared, so a visitor must not change it.
func forEachFileCall(ctx *Context, visit func(node *shimast.Node, call *shimast.CallExpression, chain []string)) {
  if ctx == nil || ctx.File == nil {
    return
  }
  nodes := fileNodesOf(ctx)
  calls := nodes.byKind[shimast.KindCallExpression]
  if nodes.chains == nil {
    nodes.chains = make([][]string, len(calls))
    for i, node := range calls {
      nodes.chains[i] = callChain(node.AsCallExpression().Expression)
    }
  }
  for i, node := range calls {
    visit(node, node.AsCallExpression(), nodes.chains[i])
  }
}

// callChain is the dotted name of a callee with its calls left out:
// `test.describe("x").only` gives test, describe, only. A callee that does not
// start at an identifier has none.
func callChain(node *shimast.Node) []string {
  node = stripParens(node)
  if node == nil {
    return nil
  }
  if name := identifierText(node); name != "" {
    return []string{name}
  }
  switch node.Kind {
  case shimast.KindPropertyAccessExpression:
    access := node.AsPropertyAccessExpression()
    if access == nil {
      return nil
    }
    chain := callChain(access.Expression)
    if len(chain) == 0 {
      return nil
    }
    return append(chain, identifierText(access.Name()))
  case shimast.KindCallExpression:
    call := node.AsCallExpression()
    if call == nil {
      return nil
    }
    return callChain(call.Expression)
  }
  return nil
}
