package linthost

import (
  "cmp"
  "slices"
  "sort"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

// sourceLayout is what the file-level format rules read from the syntax tree:
// where statements, closing braces and member headers nest, and which line
// breaks belong to a literal rather than to the layout.
//
// One walk collects all of it, because each part needs every node and the
// nesting depth is the same for every reader.
type sourceLayout struct {
  // lists holds every statement list in source order, the file's own first.
  lists []statementList
  // frames holds the lines the block-depth model places beside statements.
  frames []layoutFrame
  // templates, attributes and strings hold the literals that contain a line
  // break: template literals, JSX attribute values and other strings. Each is
  // sorted, and no two ranges of one list overlap.
  templates, attributes, strings []byteRange
  // gaps holds the edits of the blanks beside keywords.
  gaps []TextEdit
}

// statementList is one list of statements: the body of the file, of a Block or
// a ModuleBlock, or the statements of a case or default clause. The statements
// share their parent, so every question about their ancestors has one answer.
type statementList struct {
  owner *shimast.Node
  // depth is the nesting level of each statement; the file's own are level 0.
  depth      int
  statements []*shimast.Node
}

// layoutFrame is a line that is no statement but sits at a nesting depth:
//
//   - the closing `}` of a Block, ModuleBlock, CaseBlock, class, interface or
//     type literal, at the depth of the node that owns it;
//   - the header line of a class, interface or type-literal member, or of a
//     case or default clause (header is true).
type layoutFrame struct {
  node   *shimast.Node
  depth  int
  header bool
}

type sourceLayoutKey struct{}

// sourceLayoutOf returns the layout of the file under check. The rules of one
// walk share it.
func sourceLayoutOf(ctx *Context) *sourceLayout {
  if cached, ok := ctx.fileValue(sourceLayoutKey{}); ok {
    return cached.(*sourceLayout)
  }
  layout := collectSourceLayout(ctx.File)
  ctx.setFileValue(sourceLayoutKey{}, layout)
  return layout
}

func collectSourceLayout(file *shimast.SourceFile) *sourceLayout {
  w := &sourceLayoutWalker{file: file, src: file.Text(), layout: &sourceLayout{}, keywords: newKeywordGaps(file.Text())}
  w.visit = w.enter
  if file.Statements != nil {
    w.list(file.AsNode(), file.Statements.Nodes)
    for _, stmt := range file.Statements.Nodes {
      w.enter(stmt)
    }
  }
  w.layout.gaps = w.keywords.edits
  return w.layout
}

// sourceLayoutWalker carries the depth of the current node. The child callback
// is bound once, so the walk allocates only what it records.
type sourceLayoutWalker struct {
  file     *shimast.SourceFile
  src      string
  depth    int
  layout   *sourceLayout
  keywords *keywordGaps
  visit    func(*shimast.Node) bool
}

// enter records node and walks its children.
//
// A Block, ModuleBlock or clause raises the depth of the statements it holds. A
// CaseBlock, a class, an interface, a type literal and an object literal hold
// no statements themselves, but the bodies of their clauses and members nest
// one level below them. An object literal records no frame, because its braces
// stand in expression position, where the printer or the source places them.
// Several declarators hang one level below their statement, with every body in
// them.
func (w *sourceLayoutWalker) enter(node *shimast.Node) bool {
  if node == nil || isJSDocGraft(node) {
    return false
  }
  depth := w.depth
  switch node.Kind {
  case shimast.KindBlock, shimast.KindModuleBlock:
    if blockContinuesCaseLabel(w.file, node) {
      // The clause already raised the depth of the statements, and the `}`
      // aligns with the label.
      w.frame(node, depth-1, false)
    } else {
      w.frame(node, depth, false)
      w.depth++
    }
    w.list(node, node.Statements())
  case shimast.KindCaseClause, shimast.KindDefaultClause:
    w.frame(node, depth, true)
    w.depth++
    if clause := node.CaseOrDefaultClauseData(); clause != nil && clause.Statements != nil {
      w.list(node, clause.Statements.Nodes)
    }
  case shimast.KindCaseBlock,
    shimast.KindClassDeclaration,
    shimast.KindClassExpression,
    shimast.KindInterfaceDeclaration,
    shimast.KindTypeLiteral:
    w.frame(node, depth, false)
    w.depth++
  case shimast.KindObjectLiteralExpression:
    w.depth++
  case shimast.KindVariableStatement:
    if len(severalDeclarators(node)) > 0 {
      w.depth++
    }
  case shimast.KindMethodDeclaration,
    shimast.KindPropertyDeclaration,
    shimast.KindGetAccessor,
    shimast.KindSetAccessor,
    shimast.KindConstructor,
    shimast.KindMethodSignature,
    shimast.KindPropertySignature,
    shimast.KindIndexSignature:
    w.frame(node, depth, true)
  case shimast.KindNoSubstitutionTemplateLiteral,
    shimast.KindTemplateExpression,
    shimast.KindTemplateLiteralType:
    // A template inside a substitution lies within the outer range.
    w.literal(&w.layout.templates, node)
  case shimast.KindStringLiteral:
    if node.Parent != nil && node.Parent.Kind == shimast.KindJsxAttribute {
      w.literal(&w.layout.attributes, node)
    } else {
      w.literal(&w.layout.strings, node)
    }
  }
  w.keywords.visit(node)
  node.ForEachChild(w.visit)
  w.depth = depth
  return false
}

func (w *sourceLayoutWalker) list(owner *shimast.Node, statements []*shimast.Node) {
  if statements = authoredNodes(statements); len(statements) > 0 {
    w.layout.lists = append(w.layout.lists, statementList{owner: owner, depth: w.depth, statements: statements})
  }
}

func (w *sourceLayoutWalker) frame(node *shimast.Node, depth int, header bool) {
  w.layout.frames = append(w.layout.frames, layoutFrame{node: node, depth: depth, header: header})
}

func (w *sourceLayoutWalker) literal(ranges *[]byteRange, node *shimast.Node) {
  pos, end := shimscanner.SkipTrivia(w.src, node.Pos()), node.End()
  if pos < 0 || end > len(w.src) || pos >= end || !hasLineBreak(w.src[pos:end]) {
    return
  }
  if known := *ranges; len(known) > 0 && pos < known[len(known)-1].end {
    return
  }
  *ranges = append(*ranges, byteRange{pos: pos, end: end})
}

// blockContinuesCaseLabel reports whether node is the block of `case X: {`,
// whose `{` shares the label's line. Prettier indents such a block like the
// braceless `case X: stmt`, but a block on a line of its own under the clause
// like any nested block.
func blockContinuesCaseLabel(file *shimast.SourceFile, node *shimast.Node) bool {
  if node.Kind != shimast.KindBlock || node.Parent == nil ||
    (node.Parent.Kind != shimast.KindCaseClause && node.Parent.Kind != shimast.KindDefaultClause) {
    return false
  }
  src := file.Text()
  pos := shimscanner.SkipTrivia(src, node.Pos())
  return pos < 0 || pos > len(src) || !isIndentation(src[lineStartOffset(file, pos):pos])
}

// byteRange is a half-open [pos, end) span of source bytes.
type byteRange struct {
  pos int
  end int
}

// outermostRanges sorts ranges that are disjoint or nested, and drops the
// nested ones.
func outermostRanges(ranges []byteRange) []byteRange {
  slices.SortFunc(ranges, func(a, b byteRange) int {
    return cmp.Or(cmp.Compare(a.pos, b.pos), cmp.Compare(b.end, a.end))
  })
  end := -1
  return slices.DeleteFunc(ranges, func(r byteRange) bool {
    if r.pos < end {
      return true
    }
    end = r.end
    return false
  })
}

// insideRange reports whether offset i lies strictly inside one of the sorted,
// disjoint ranges. A line break that only touches a boundary is outside.
func insideRange(ranges []byteRange, i int) bool {
  at := sort.Search(len(ranges), func(k int) bool { return ranges[k].end > i })
  return at < len(ranges) && ranges[at].pos < i
}
