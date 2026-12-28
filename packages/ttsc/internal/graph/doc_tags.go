package graph

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

// DocTag is one documentation tag TypeScript itself does not recognize, written
// on a workspace declaration, with comment text rendered into one line.
//
// A convention attaches a declaration to something outside the type system — a
// specification section, an API operation, a reference document — and writes
// that attachment as a tag. `@evidence docs/pricing.md#sale`, `@reference
// https://…`, and a consumer's own `@spec` are the same fact in three
// spellings, and none of them is expressible as an edge because the thing on
// the other end is not a TypeScript declaration.
//
// The population is defined by the compiler rather than by us: these are the
// tags the parser had no meaning for, so it kept them as
// KindJSDocUnknownTag. A known tag — `@param`, `@returns`, `@deprecated` — has
// its own AST shape and its own meaning and is not this. Naming particular tags
// here would make the compiler host know one convention and leave out every
// other convention's tags.
//
// Nothing is interpreted. Target is not split out of Text, because which part
// of a tag's text names a thing is a convention's rule and this pass enforces
// none; a consumer that ranks on a leading token does so in the layer that
// declares its selection heuristic. This is the contract Decorator already
// keeps for `@Controller`/`@Get`.
//
// @evidence contracts/common.md#principled-implementation Unknown-tag AST nodes preserve their written name and text while target identity associates the fact with its declaration.
// @evidence contracts/common.md#clear-and-simple-design Source coordinates support collection deduplication without adding convention judgments to the record.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The collector admits usable compiler-classified unknown tags without a handpicked convention allowlist; recognized tag kinds remain outside this population.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs explain unknown versus recognized tags, uninterpreted text and collection-only positions, using the documentation skill's separated members and tags.
// @evidenceExclude contracts/performance.md#efficient-algorithms This record represents tag facts; traversal and deduplication belong to collection operations.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The enclosing graph build owns shared AST reads.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The record does not own retention or native resources.
// @evidence contracts/portability.md#os-neutral-implementation The path-bearing Target uses graph node-ID encoding and later shared dump projection; this record does not resolve native aliases or certify physical identity.
type DocTag struct {
  // Target is the id of the graph node the tag was written on.
  Target string

  // Name is the tag name without its `@` (`evidence`, `evidenceExclude`,
  // `reference`).
  Name string

  // Text is everything after the tag name, with the comment's leading asterisks
  // and per-line indentation removed and its lines joined by single spaces.
  // Empty when the tag carries no text.
  Text string

  // Pos and End bound the written tag. They are not published — a tag rides its
  // target node, which carries the span a reader cites — and exist so one tag
  // above two declarations of a name counts once.
  Pos int

  End int
}

// collectDocTags records a DocTag for every unrecognized documentation tag on
// declaration, attributed to the graph node identified by targetID.
//
// It runs from putDeclaredNode rather than from a pass of its own, so every
// declaration form the build records — a function, a class, an interface member,
// a variable binding, a closure, a namespace member — carries its tags without
// each form having to remember to ask. A merged identity therefore accumulates
// the tags of every declaration that names it: an overload run documented on its
// signature and implemented below keeps the signature's tags, which putting this
// inside the node-creation branch would have dropped.
//
// Positions deduplicate, because `var a = 1, a = 2` declares one name twice
// below one documentation block, and a tag is a property of where it is written.
func collectDocTags(g *Graph, targetID string, declaration *shimast.Node, file *shimast.SourceFile, docs []*shimast.Node) {
  if len(docs) == 0 {
    return
  }
  if g.docHosts == nil {
    g.docHosts = map[string][]docHost{}
  }
  path := string(file.FileName())
  g.docHosts[path] = append(g.docHosts[path], docHost{target: targetID, declaration: declaration})
  if g.docTagPositions == nil {
    g.docTagPositions = map[docTagKey]struct{}{}
  }
  for _, doc := range docs {
    comment := doc.AsJSDoc()
    if comment.Tags == nil {
      continue
    }
    for _, tag := range comment.Tags.Nodes {
      fact := docTagFact(tag)
      if fact == nil {
        continue
      }
      fact.Target = targetID
      key := docTagKey{target: targetID, pos: fact.Pos, end: fact.End}
      if _, seen := g.docTagPositions[key]; seen {
        continue
      }
      g.docTagPositions[key] = struct{}{}
      g.DocTags = append(g.DocTags, fact)
    }
  }
}

// documentationOf returns the documentation blocks that describe declaration.
//
// A variable's block is the one place the node the graph records and the node
// the parser attached the documentation to are different. TypeScript attaches
// one leading block to the variable *statement*, while the graph records a node
// per binding, so asking the binding directly finds nothing and every citation
// written on a `const` would be lost. The statement is reached through its
// declaration list, and both hops are checked rather than assumed.
//
// One statement can declare several bindings (`export const a = 1, b = 2`), and
// then its block genuinely documents all of them: the text is above the
// statement, and nothing in the source says it belongs to the first binding
// only. Each binding's node therefore carries it, which is the same answer the
// evidence host model reaches from the other direction.
//
// The walk stops there. A binding element inside a destructuring pattern is
// given no documentation by the parser, so climbing further would invent an
// association the source does not make.
func documentationOf(declaration *shimast.Node, file *shimast.SourceFile) []*shimast.Node {
  if docs := declaration.JSDoc(file); len(docs) > 0 {
    return docs
  }
  if declaration.Kind != shimast.KindVariableDeclaration {
    return nil
  }
  statement := declaration.Parent.Parent
  if statement.Kind != shimast.KindVariableStatement {
    return nil
  }
  return statement.JSDoc(file)
}

// docProse renders what the documentation says before its first tag as one
// line. Of several blocks above one declaration the nearest speaks for it, as
// it does in the language service, even when it holds only tags.
func docProse(docs []*shimast.Node) string {
  if len(docs) == 0 {
    return ""
  }
  return docTagText(docs[len(docs)-1].AsJSDoc().Comment)
}

// docTagKey identifies one written tag on one target.
type docTagKey struct {
  target string
  pos    int
  end    int
}

// docTagFact reads one tag node into a DocTag, or nil when the tag is one
// TypeScript recognizes or carries no usable name.
func docTagFact(tag *shimast.Node) *DocTag {
  if tag.Kind != shimast.KindJSDocUnknownTag {
    return nil
  }
  unknown := tag.AsJSDocUnknownTag()
  name := unknown.TagName.Text()
  if name == "" {
    return nil
  }
  return &DocTag{
    Name: name,
    Text: docTagText(unknown.Comment),
    Pos:  tag.Pos(),
    End:  tag.End(),
  }
}

// docTagText renders the comment list of a tag, or of a whole block, as one
// line.
//
// The text is a list of comment nodes: plain text runs, and link nodes for
// `{@link Foo}` and its two variants. The link nodes are rendered back to the
// braced form they were written in, because a consumer matching a citation
// target has to see the target as the author wrote it — and because the same
// link is separately available as a resolved edge, so dropping the text here
// would leave the two halves unable to be read together.
//
// Lines join with single spaces. A documentation comment carries its own
// leading asterisks and indentation on every line after the first, and neither
// is content; joining on a space is also what makes a reason written across
// three lines one string rather than three.
func docTagText(comment *shimast.NodeList) string {
  if comment == nil {
    return ""
  }
  var out strings.Builder
  for _, node := range comment.Nodes {
    switch node.Kind {
    case shimast.KindJSDocLink:
      writeDocTagLink(&out, "{@link ", node)
    case shimast.KindJSDocLinkCode:
      writeDocTagLink(&out, "{@linkcode ", node)
    case shimast.KindJSDocLinkPlain:
      writeDocTagLink(&out, "{@linkplain ", node)
    default:
      out.WriteString(shimast.NodeText(node))
    }
  }
  return joinDocTagLines(out.String())
}

// writeDocTagLink renders one link node back to its written form. The name and
// the trailing text are separate fields on the node, so `{@link A.B rest}` is
// reassembled rather than read off one string.
func writeDocTagLink(out *strings.Builder, opener string, node *shimast.Node) {
  name := shimast.NodeText(docLinkName(node))
  out.WriteString(opener)
  out.WriteString(name)
  text := shimast.NodeText(node)
  if text != "" {
    if name != "" {
      out.WriteString(" ")
    }
    out.WriteString(text)
  }
  out.WriteString("}")
}

// joinDocTagLines collapses a tag's physical lines into one and normalizes the
// whitespace runs a documentation comment adds around them.
//
// strings.Fields splits on every Unicode space, which covers the four
// ECMAScript line terminators — LF, CR, U+2028, U+2029 — so a CRLF checkout and
// an LF one produce the same string, and a reason written across three comment
// lines becomes one.
func joinDocTagLines(text string) string {
  return strings.Join(strings.Fields(text), " ")
}

// collectDocRefs records an edge from each declaration to the symbols its own
// documentation names through an inline link.
//
// The checker resolves such a name and counts it as a use — a `noUnusedLocals`
// project keeps an import that exists only to support a link — so this is a
// compiler fact, not a text match. The link node carries an EntityName,
// which is the node class typeRefEdge already resolves, so the resolution and
// the external-boundary and self-reference rules are the existing ones.
//
// Links are read from the whole documentation comment rather than from tags
// alone: a link under `@evidence`, under `@see`, and in ordinary prose are one
// relation, and privileging a tag would put one convention's name inside the
// compiler host.
func (g *Graph) collectDocRefs(checker *shimchecker.Checker, file *shimast.SourceFile) {
  for _, host := range g.docHosts[string(file.FileName())] {
    for _, doc := range documentationOf(host.declaration, file) {
      g.docRefsWithin(checker, host.target, doc)
    }
  }
}

// docHost is one declaration that carries documentation, paired with the graph
// node the build pass attributed it to. They are grouped by file, because the
// edge pass asks once per file and a flat slice would make that a scan of every
// documented declaration in the project for each one.
//
// The edge pass resolves links from exactly the declarations that carry the
// tags. Its container walk never visits a class, an interface or a namespace as
// a node of its own, so a link in the documentation of a class would resolve to
// nothing there. It also hands a property member to the property and to its
// class, which would make the class name what only its member's documentation
// mentions.
type docHost struct {
  target      string
  declaration *shimast.Node
}

// docRefsWithin resolves every inline link inside one documentation comment.
//
// The walk descends through each tag with ForEachChild rather than reading a
// tag's comment field, because that field lives on a per-kind struct: a
// type-asserted read crashes on the first `@param` it meets, and a switch over
// the kinds that carry one would cover the thirty tag shapes TypeScript models
// only until it missed one. Every tag node visits its own comment list, so one
// recursion reaches a link under `@evidence`, under `@see`, and under whatever
// tag a consumer invents, which is the rule this edge is defined by.
//
// The JSDoc node itself reports no children, so its prose comment is walked
// explicitly beside the tags.
func (g *Graph) docRefsWithin(checker *shimchecker.Checker, from string, doc *shimast.Node) {
  comment := doc.AsJSDoc()
  for _, node := range comment.Comment.Nodes {
    g.docRefsInSubtree(checker, from, node)
  }
  if comment.Tags == nil {
    return
  }
  for _, tag := range comment.Tags.Nodes {
    g.docRefsInSubtree(checker, from, tag)
  }
}

// docRefsInSubtree resolves the links anywhere under one documentation node.
func (g *Graph) docRefsInSubtree(checker *shimchecker.Checker, from string, node *shimast.Node) {
  if name := docLinkName(node); name != nil {
    g.docRefEdge(checker, from, name)
    // A link's own subtree is the name just resolved; descending would resolve
    // it a second time under a different node.
    return
  }
  node.ForEachChild(func(child *shimast.Node) bool {
    g.docRefsInSubtree(checker, from, child)
    return false
  })
}

// docLinkName returns the entity name a link node points at, or nil for a
// comment node that is not a link or a link that names nothing — `{@link}` with
// only text is a formatting choice, not a reference.
func docLinkName(node *shimast.Node) *shimast.Node {
  switch node.Kind {
  case shimast.KindJSDocLink, shimast.KindJSDocLinkCode, shimast.KindJSDocLinkPlain:
    return node.Name()
  }
  return nil
}

// docRefEdge resolves one link name to its declaration and records the edge,
// skipping an unresolved name and a self-reference exactly as typeRefEdge does.
func (g *Graph) docRefEdge(checker *shimchecker.Checker, from string, name *shimast.Node) {
  target := g.resolve(checker, name)
  if target == nil {
    return
  }
  to := g.ensureTargetNode(target, anyMeaning)
  if to == "" || to == from {
    return
  }
  g.addEdgeAt(from, to, EdgeDocRef, "", name.Pos(), name.End())
}
