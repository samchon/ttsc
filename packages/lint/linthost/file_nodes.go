package linthost

import (
  "slices"
  "sync"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type fileNodesKey struct{}

// fileNodes holds every node of one file in preorder and joins the ones of each
// kind.
//
// The rules that search a whole file want a few kinds each, so a file was once
// walked for every one of them. A place is one more than the index of a node, so
// that zero stands for none.
type fileNodes struct {
  nodes []*shimast.Node
  // next holds for each node the place of the next one of its kind.
  next []int32
  // first holds the place of the first node of each kind.
  first [shimast.KindCount]int32

  // calls holds the calls of the file with the dotted name of each in chains,
  // once a rule asks.
  calls     []*shimast.Node
  chains    [][]string
  callsOnce sync.Once
}

// sharedFile is what both walks of a file read. They can overlap, so the first
// that asks for a part builds it and the other waits. No rule changes a part.
type sharedFile struct {
  nodes    sharedFileNodes
  comments sharedFileComments
  scopes   sharedFileScopes
}

// release drops the parts when the last walk has ended.
func (s *sharedFile) release() {
  s.nodes.nodes, s.comments.tokens, s.scopes.scopes = nil, nil, nil
}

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
  // The parser counted what it made, so the two lists do not grow.
  nodes := &fileNodes{
    nodes: make([]*shimast.Node, 0, file.NodeCount),
    next:  make([]int32, 0, file.NodeCount),
  }
  var last [shimast.KindCount]int32
  walkDescendants(file.AsNode(), func(node *shimast.Node) {
    nodes.nodes = append(nodes.nodes, node)
    nodes.next = append(nodes.next, 0)
    kind, place := int(node.Kind), int32(len(nodes.nodes))
    if kind < 0 || kind >= len(last) {
      return
    }
    if previous := last[kind]; previous != 0 {
      nodes.next[previous-1] = place
    } else {
      nodes.first[kind] = place
    }
    last[kind] = place
  })
  return nodes
}

// ofKind returns a new list of the nodes of one kind.
func (n *fileNodes) ofKind(kind shimast.Kind) []*shimast.Node {
  var list []*shimast.Node
  for place := n.first[kind]; place != 0; place = n.next[place-1] {
    list = append(list, n.nodes[place-1])
  }
  return list
}

// fileNodesOf returns the nodes of the file of ctx, which must have one.
func fileNodesOf(ctx *Context) *fileNodes {
  if cached, ok := ctx.fileValue(fileNodesKey{}); ok {
    return cached.(*fileNodes)
  }
  var nodes *fileNodes
  if ctx.shared != nil {
    nodes = ctx.shared.nodes.get(ctx.File)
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
  nodes := fileNodesOf(ctx)
  for place := nodes.first[kind]; place != 0; place = nodes.next[place-1] {
    visit(nodes.nodes[place-1])
  }
}

// forEachFileNodeOf visits the nodes of several kinds in the file of ctx, in the
// order walkDescendants meets them.
func forEachFileNodeOf(ctx *Context, kinds []shimast.Kind, visit func(*shimast.Node)) {
  if ctx == nil || ctx.File == nil {
    return
  }
  nodes := fileNodesOf(ctx)
  heads := make([]int32, 0, len(kinds))
  for _, kind := range kinds {
    if place := nodes.first[kind]; place != 0 {
      heads = append(heads, place)
    }
  }
  for len(heads) != 0 {
    earliest := 0
    for i, place := range heads {
      if place < heads[earliest] {
        earliest = i
      }
    }
    place := heads[earliest]
    if next := nodes.next[place-1]; next != 0 {
      heads[earliest] = next
    } else {
      heads = slices.Delete(heads, earliest, earliest+1)
    }
    visit(nodes.nodes[place-1])
  }
}

// fileHasNodeOf reports whether the file of ctx holds a node of one of kinds.
func fileHasNodeOf(ctx *Context, kinds ...shimast.Kind) bool {
  if ctx == nil || ctx.File == nil {
    return false
  }
  nodes := fileNodesOf(ctx)
  return slices.ContainsFunc(kinds, func(kind shimast.Kind) bool { return nodes.first[kind] != 0 })
}

// forEachFileCall visits the calls of the file of ctx with the chain of each, as
// callChain gives it. The chain is shared, so a visitor must not change it.
func forEachFileCall(ctx *Context, visit func(node *shimast.Node, call *shimast.CallExpression, chain []string)) {
  if ctx == nil || ctx.File == nil {
    return
  }
  nodes := fileNodesOf(ctx)
  nodes.callsOnce.Do(func() {
    nodes.calls = nodes.ofKind(shimast.KindCallExpression)
    nodes.chains = make([][]string, len(nodes.calls))
    for i, node := range nodes.calls {
      nodes.chains[i] = callChain(node.AsCallExpression().Expression)
    }
  })
  for i, node := range nodes.calls {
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
