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
    // In `a.b().c().d()` each callee holds the call before it, which comes next
    // in preorder. Its chain is ready when the calls are read from the last, so
    // each callee reads only its own names, and the chains grow in one array.
    var inner *shimast.Node
    var chain []string
    for i := len(nodes.calls) - 1; i >= 0; i-- {
      node := nodes.calls[i]
      chain = extendCallChain(node.AsCallExpression().Expression, inner, chain)
      nodes.chains[i], inner = chain, node
    }
  })
  for i, node := range nodes.calls {
    chain := nodes.chains[i]
    // The room behind a chain holds the names of the next one.
    visit(node, node.AsCallExpression(), slices.Clip(chain))
  }
}

// callChain is the dotted name of a callee with its calls and template tags left
// out: `test.describe("x").only` gives test, describe, only. Parentheses and type
// assertions change nothing, and `test["only"]` reads like `test.only`.
//
// A private member keeps its `#`. A member whose key the source does not tell is
// "", and so is the start of a callee that begins at no name, such as
// `(await page()).first`. `this` and `super` count as names.
func callChain(node *shimast.Node) []string {
  return extendCallChain(node, nil, nil)
}

// extendCallChain is callChain for a callee that may contain the call known,
// whose own chain is given. The result may take the room behind that chain.
func extendCallChain(node, known *shimast.Node, chain []string) []string {
  // names holds the names behind known, from the last to the first.
  var names []string
  for {
    node = unwrapReferenceExpression(node)
    if node == nil {
      return nil
    }
    if node == known {
      slices.Reverse(names)
      return append(chain, names...)
    }
    before, name, member := callChainStep(node)
    if before == nil {
      names = append(names, name)
      slices.Reverse(names)
      return names
    }
    if member {
      names = append(names, name)
    }
    node = before
  }
}

// callChainRoot returns the expression that the chain of a callee starts at,
// without the parentheses and type assertions around it: `test` for
// `(test as any).only`.
func callChainRoot(node *shimast.Node) *shimast.Node {
  for {
    node = unwrapReferenceExpression(node)
    if node == nil {
      return nil
    }
    before, _, _ := callChainStep(node)
    if before == nil {
      return node
    }
    node = before
  }
}

// callChainStep takes the last part off a callee. It returns the expression in
// front of the part and, for a member, its name. In front of the start of the
// chain stands nil, and name is that of the start.
func callChainStep(node *shimast.Node) (before *shimast.Node, name string, member bool) {
  switch node.Kind {
  case shimast.KindIdentifier:
    return nil, identifierText(node), false
  case shimast.KindThisKeyword:
    return nil, "this", false
  case shimast.KindSuperKeyword:
    return nil, "super", false
  case shimast.KindCallExpression:
    return node.AsCallExpression().Expression, "", false
  case shimast.KindTaggedTemplateExpression:
    return node.AsTaggedTemplateExpression().Tag, "", false
  }
  parts, ok := referenceMemberParts(node)
  if !ok {
    return nil, "", false
  }
  if parts.staticKey != nil {
    name = *parts.staticKey
  }
  return parts.object, name, true
}

// callChainHasUnknown reports whether the source leaves a name of the chain
// open, as `test[mode]` does.
func callChainHasUnknown(chain []string) bool {
  return slices.Contains(chain, "")
}

// callsOwnMethod reports whether the chain calls a method of the class around
// it, as `this.first()` does, and not one of an object of a library.
func callsOwnMethod(chain []string) bool {
  return len(chain) == 2 && (chain[0] == "this" || chain[0] == "super")
}
