package linthost

import (
  "sync"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type fileNodesKey struct{}

// fileNodes holds every node of one file by kind, each list in preorder.
//
// The rules that search a whole file want a few kinds each, so a file was once
// walked for every one of them.
type fileNodes struct {
  // slots holds one more than the index of each kind in lists. A file has nodes
  // of a small part of all kinds.
  slots [shimast.KindCount]uint16
  lists []kindNodes

  // chains holds the dotted name of each call, once a rule asks.
  chains     [][]string
  chainsOnce sync.Once
}

// kindNodes is the nodes of one kind with the position of each in the preorder
// of the file.
type kindNodes struct {
  nodes []*shimast.Node
  order []int32
}

// sharedFileNodes is the list both walks of a file read. They can overlap, so
// the first that asks builds it and the other waits.
type sharedFileNodes struct {
  once  sync.Once
  nodes *fileNodes
}

func (s *sharedFileNodes) get(file *shimast.SourceFile) *fileNodes {
  s.once.Do(func() { s.nodes = newFileNodes(file) })
  return s.nodes
}

// writeKinds are the nodes that can write to a name, for writeTargetIdentifiers.
var writeKinds = []shimast.Kind{
  shimast.KindBinaryExpression,
  shimast.KindPrefixUnaryExpression,
  shimast.KindPostfixUnaryExpression,
  shimast.KindForInStatement,
  shimast.KindForOfStatement,
}

// functionLikeKinds are the kinds isFunctionLikeKind accepts.
var functionLikeKinds = []shimast.Kind{
  shimast.KindFunctionDeclaration,
  shimast.KindFunctionExpression,
  shimast.KindArrowFunction,
  shimast.KindMethodDeclaration,
  shimast.KindGetAccessor,
  shimast.KindSetAccessor,
  shimast.KindConstructor,
}

func newFileNodes(file *shimast.SourceFile) *fileNodes {
  nodes := &fileNodes{}
  position := int32(0)
  walkDescendants(file.AsNode(), func(node *shimast.Node) {
    if kind := int(node.Kind); kind >= 0 && kind < len(nodes.slots) {
      slot := nodes.slots[kind]
      if slot == 0 {
        nodes.lists = append(nodes.lists, kindNodes{})
        slot = uint16(len(nodes.lists))
        nodes.slots[kind] = slot
      }
      list := &nodes.lists[slot-1]
      list.nodes = append(list.nodes, node)
      list.order = append(list.order, position)
    }
    position++
  })
  return nodes
}

// ofKind returns the nodes of one kind. The caller must not change the list.
func (n *fileNodes) ofKind(kind shimast.Kind) []*shimast.Node {
  return n.list(kind).nodes
}

func (n *fileNodes) list(kind shimast.Kind) kindNodes {
  if slot := n.slots[kind]; slot != 0 {
    return n.lists[slot-1]
  }
  return kindNodes{}
}

// fileNodesOf returns the nodes of the file of ctx, which must have one.
func fileNodesOf(ctx *Context) *fileNodes {
  if cached, ok := ctx.fileValue(fileNodesKey{}); ok {
    return cached.(*fileNodes)
  }
  var nodes *fileNodes
  if ctx.sharedNodes != nil {
    nodes = ctx.sharedNodes.get(ctx.File)
  } else {
    nodes = newFileNodes(ctx.File)
  }
  ctx.setFileValue(fileNodesKey{}, nodes)
  return nodes
}

// forEachFileNode visits the nodes of one kind in the file of ctx, in the order
// walkDescendants meets them.
func forEachFileNode(ctx *Context, kind shimast.Kind, visit func(*shimast.Node)) {
  if ctx == nil || ctx.File == nil {
    return
  }
  for _, node := range fileNodesOf(ctx).ofKind(kind) {
    visit(node)
  }
}

// forEachFileNodeOf visits the nodes of several kinds in the file of ctx, in the
// order walkDescendants meets them.
func forEachFileNodeOf(ctx *Context, kinds []shimast.Kind, visit func(*shimast.Node)) {
  if ctx == nil || ctx.File == nil {
    return
  }
  nodes := fileNodesOf(ctx)
  heads := make([]kindNodes, 0, len(kinds))
  for _, kind := range kinds {
    if list := nodes.list(kind); len(list.nodes) != 0 {
      heads = append(heads, list)
    }
  }
  for len(heads) != 0 {
    next := 0
    for i := 1; i < len(heads); i++ {
      if heads[i].order[0] < heads[next].order[0] {
        next = i
      }
    }
    head := &heads[next]
    node := head.nodes[0]
    head.nodes, head.order = head.nodes[1:], head.order[1:]
    if len(head.nodes) == 0 {
      heads = append(heads[:next], heads[next+1:]...)
    }
    visit(node)
  }
}

// fileHasNodeOf reports whether the file of ctx holds a node of one of kinds.
func fileHasNodeOf(ctx *Context, kinds ...shimast.Kind) bool {
  if ctx == nil || ctx.File == nil {
    return false
  }
  nodes := fileNodesOf(ctx)
  for _, kind := range kinds {
    if nodes.slots[kind] != 0 {
      return true
    }
  }
  return false
}

// forEachFileCall visits the calls of the file of ctx with the chain of each, as
// callChain gives it. The chain is shared, so a visitor must not change it.
func forEachFileCall(ctx *Context, visit func(node *shimast.Node, call *shimast.CallExpression, chain []string)) {
  if ctx == nil || ctx.File == nil {
    return
  }
  nodes := fileNodesOf(ctx)
  calls := nodes.ofKind(shimast.KindCallExpression)
  nodes.chainsOnce.Do(func() {
    nodes.chains = make([][]string, len(calls))
    for i, node := range calls {
      nodes.chains[i] = callChain(node.AsCallExpression().Expression)
    }
  })
  for i, node := range calls {
    visit(node, node.AsCallExpression(), nodes.chains[i])
  }
}

// callChain is the dotted name of a callee with its calls and template tags left
// out: `test.describe("x").only` gives test, describe, only. A callee that does not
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
  case shimast.KindTaggedTemplateExpression:
    return callChain(node.AsTaggedTemplateExpression().Tag)
  }
  return nil
}
