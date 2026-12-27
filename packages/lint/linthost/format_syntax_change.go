// This file decides whether a formatted text still says what its source said.
//
// A format rule may move text, and it owns commas, semicolons, parentheses and
// quotes. Everything else has to stay, whatever a rule made of a syntax its
// author did not think of. The formatter therefore compares a changed file with
// its source once, and keeps the source when they differ.
package linthost

import (
  "cmp"
  "fmt"
  "regexp"
  "slices"
  "strings"
  "unicode"
  "unicode/utf8"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

// syntaxUnit is a piece of source text that a formatter may move but not change.
type syntaxUnit struct {
  text       string
  start, end int
  comment    bool
}

// syntaxNode is one node of a tree without its text.
type syntaxNode struct {
  depth int
  kind  shimast.Kind
}

func (n syntaxNode) String() string {
  return fmt.Sprintf("%s at depth %d", n.kind, n.depth)
}

func compareSyntaxNodes(a, b syntaxNode) int {
  return cmp.Or(a.depth-b.depth, int(a.kind)-int(b.kind))
}

// jsdocTagName finds what format/jsdoc may rename inside a comment.
var jsdocTagName = regexp.MustCompile(`@[A-Za-z]+`)

// syntaxChange describes what the named format rules lost, added or reordered
// between two trees of a file, or returns "".
//
// Commas, semicolons and parentheses are the punctuation a formatter owns, so
// the tree alone answers for them. The rules that sort declarations may reorder
// and merge whole ones, which leaves the set of the units and nodes. The rule
// for JSDoc may rename a tag and move it with its text inside the comment.
//
// Only the statements that changed are read. A kept order needs no sorting, so
// the sets are built for a file whose order did change.
func syntaxChange(before, after *shimast.SourceFile, rules map[string]struct{}) string {
  _, imports := rules[formatSortImports{}.Name()]
  _, exports := rules[formatSortExports{}.Name()]
  _, tags := rules[formatJSDoc{}.Name()]

  oldPart, newPart := changedSyntax(before, after)
  was, is := oldPart.read(tags), newPart.read(tags)
  change := was.changeTo(is)
  if change == "" || !imports && !exports {
    return change
  }
  if was.asSet().changeTo(is.asSet()) == "" {
    return ""
  }
  // What a merge took away can still stand in a statement that did not change.
  return wholeSyntax(before).read(tags).asSet().changeTo(wholeSyntax(after).read(tags).asSet())
}

// syntaxPart is a run of a file's statements with the text around them.
type syntaxPart struct {
  file       *shimast.SourceFile
  statements []*shimast.Node
  start, end int
}

// wholeSyntax returns the part that holds all of file.
func wholeSyntax(file *shimast.SourceFile) syntaxPart {
  return syntaxPart{file: file, statements: file.Statements.Nodes, end: len(file.Text())}
}

// changedSyntax returns the parts of two trees between the statements that
// both files begin with and those that both end with.
//
// The same text in the same place parses to the same tree, so what is left out
// cannot differ. A statement that the parser made from a JSDoc comment lies
// inside the text of the next one, and neither is left out.
func changedSyntax(before, after *shimast.SourceFile) (syntaxPart, syntaxPart) {
  a, b := wholeSyntax(before), wholeSyntax(after)
  for len(a.statements) > 0 && len(b.statements) > 0 {
    first, second := a.statements[0], b.statements[0]
    if first.Pos() != a.start || second.Pos() != b.start ||
      before.Text()[a.start:first.End()] != after.Text()[b.start:second.End()] {
      break
    }
    a.start, a.statements = first.End(), a.statements[1:]
    b.start, b.statements = second.End(), b.statements[1:]
  }
  for len(a.statements) > 0 && len(b.statements) > 0 {
    first, firstApart := a.lastStart()
    second, secondApart := b.lastStart()
    if !firstApart || !secondApart || before.Text()[first:a.end] != after.Text()[second:b.end] {
      break
    }
    a.end, a.statements = first, a.statements[:len(a.statements)-1]
    b.end, b.statements = second, b.statements[:len(b.statements)-1]
  }
  return a, b
}

// lastStart returns where the last statement starts, and whether that is where
// the text before it ends.
func (p syntaxPart) lastStart() (int, bool) {
  last, end := len(p.statements)-1, p.start
  if last > 0 {
    end = p.statements[last-1].End()
  }
  start := p.statements[last].Pos()
  return start, start == end
}

// syntaxContent is what a part of a file says: its texts without the
// punctuation that a formatter owns, and its nodes.
type syntaxContent struct {
  texts []string
  nodes []syntaxNode
}

// read returns the content of the part. With tags, the names of JSDoc tags and
// their order in a comment do not count.
func (p syntaxPart) read(tags bool) syntaxContent {
  literals, nodes := p.walk(tags)
  content := syntaxContent{nodes: nodes}
  p.eachUnit(literals, func(unit syntaxUnit) {
    switch {
    case unit.comment && tags:
      content.texts = append(content.texts, jsdocWithoutTagOrder(jsdocTagName.ReplaceAllString(unit.text, "@")))
    case unit.text == "" || !strings.Contains(",;()", unit.text):
      content.texts = append(content.texts, unit.text)
    }
  })
  return content
}

// jsdocWithoutTagOrder sorts the tags of a JSDoc comment by their text. Lines
// that follow a tag stay behind it. The number of empty lines is kept, and not
// their places. Other comments are returned as they are.
func jsdocWithoutTagOrder(comment string) string {
  body, ok := strings.CutPrefix(comment, "/**")
  if !ok {
    return comment
  }
  head, tags, empty := "", []string(nil), 0
  for line := range strings.SplitSeq(strings.TrimSuffix(body, "*/"), "\n") {
    line = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(line), "*"))
    switch {
    case line == "":
      empty++
    case line[0] == '@':
      tags = append(tags, line)
    case len(tags) == 0:
      head += line + "\n"
    default:
      tags[len(tags)-1] += "\n" + line
    }
  }
  slices.Sort(tags)
  return fmt.Sprintf("/**%s%s%d*/", head, strings.Join(tags, "\n"), empty)
}

// asSet sorts the content in place and returns it without repetitions.
func (c syntaxContent) asSet() syntaxContent {
  slices.Sort(c.texts)
  slices.SortFunc(c.nodes, compareSyntaxNodes)
  return syntaxContent{texts: slices.Compact(c.texts), nodes: slices.Compact(c.nodes)}
}

// changeTo describes the first difference to after, or returns "".
func (c syntaxContent) changeTo(after syntaxContent) string {
  if change := firstSyntaxChange("text", c.texts, after.texts); change != "" {
    return change
  }
  return firstSyntaxChange("node", c.nodes, after.nodes)
}

// firstSyntaxChange describes the first place where two lists differ, or
// returns "".
func firstSyntaxChange[T comparable](name string, before, after []T) string {
  at := 0
  for at < min(len(before), len(after)) && before[at] == after[at] {
    at++
  }
  if at == len(before) && at == len(after) {
    return ""
  }
  describe := func(list []T) string {
    if at == len(list) {
      return "nothing"
    }
    return fmt.Sprintf("%q", fmt.Sprint(list[at]))
  }
  return fmt.Sprintf("%s %d was %s and became %s", name, at, describe(before), describe(after))
}

// walk returns the literals of the part in the order of the text, and the depth
// and kind of every node.
//
// The parser gives the literals, since only it knows where a template, a regular
// expression or JSX text ends. A string stands for its value, whatever quotes
// and escapes spell it.
//
// Grouping parentheses and empty statements are no nodes here, and a property
// name counts the same with and without quotes. An empty statement that is a
// body still shows, since the next statement would take its place and its depth.
//
// With tags, what the parser copied out of JSDoc comments stands sorted behind
// the nodes of the code, since the order of the tags decides the order of the
// copies.
func (p syntaxPart) walk(tags bool) ([]syntaxUnit, []syntaxNode) {
  file, text := p.file, p.file.Text()
  var literals []syntaxUnit
  var nodes []syntaxNode
  var grafts [][]syntaxNode
  depth := 0
  var visit func(*shimast.Node) bool
  visit = func(node *shimast.Node) bool {
    if tags && isJSDocGraft(node) && !isJSDocCast(node) {
      code := nodes
      nodes, tags = nil, false
      visit(node)
      grafts = append(grafts, nodes)
      nodes, tags = code, true
      return false
    }
    outer, kind := depth, node.Kind
    switch kind {
    case shimast.KindParenthesizedExpression, shimast.KindEmptyStatement, shimast.KindSemicolonClassElement:
    default:
      if kind == shimast.KindStringLiteral && node.Parent.Name() == node {
        kind = shimast.KindIdentifier
      }
      nodes = append(nodes, syntaxNode{depth: depth, kind: kind})
      depth++
    }
    value, literal := "", true
    start := node.Pos()
    switch node.Kind {
    case shimast.KindStringLiteral:
      start = shimscanner.GetTokenPosOfNode(node, file, false)
      value = node.Text()
      if node.Parent.Kind == shimast.KindJsxAttribute {
        // It has no escapes, so its line ends are those of the file.
        value = strings.ReplaceAll(value, "\r\n", "\n")
      }
    case shimast.KindJsxText:
      // Its leading spaces are text, not trivia.
      value = strings.ReplaceAll(text[start:node.End()], "\r\n", "\n")
    case shimast.KindNoSubstitutionTemplateLiteral, shimast.KindTemplateHead, shimast.KindTemplateMiddle,
      shimast.KindTemplateTail, shimast.KindRegularExpressionLiteral:
      start = shimscanner.GetTokenPosOfNode(node, file, false)
      value = strings.ReplaceAll(text[start:node.End()], "\r\n", "\n")
    default:
      literal = false
    }
    if literal && node.End() > start {
      literals = append(literals, syntaxUnit{text: value, start: start, end: node.End()})
    }
    node.ForEachChild(visit)
    depth = outer
    return false
  }
  for _, statement := range p.statements {
    visit(statement)
  }
  slices.SortStableFunc(literals, func(a, b syntaxUnit) int { return a.start - b.start })
  slices.SortFunc(grafts, func(a, b []syntaxNode) int { return slices.CompareFunc(a, b, compareSyntaxNodes) })
  return literals, append(nodes, slices.Concat(grafts...)...)
}

// eachUnit splits the text of the part into its comments, its given literals,
// words and punctuation characters, and visits each.
func (p syntaxPart) eachUnit(literals []syntaxUnit, visit func(syntaxUnit)) {
  text := p.file.Text()[:p.end]
  for i := p.start; i < len(text); {
    // A node that JSDoc declares lies inside a comment already passed.
    for len(literals) > 0 && literals[0].start < i {
      literals = literals[1:]
    }
    if len(literals) > 0 && literals[0].start == i {
      visit(literals[0])
      i = literals[0].end
      continue
    }
    rest, end := text[i:], i+1
    if space := syntaxSpace(rest); space > 0 {
      i += space
      continue
    }
    comment := false
    switch {
    case strings.HasPrefix(rest, "//"), i == 0 && strings.HasPrefix(rest, "#!"):
      comment, end = true, len(text)
      if line := lineBreakIndex(rest); line >= 0 {
        end = i + line
      }
    case strings.HasPrefix(rest, "/*"):
      comment, end = true, i+strings.Index(rest, "*/")+2
    case isSyntaxWord(text[i]):
      for end < len(text) && isSyntaxWord(text[end]) && syntaxSpace(text[end:]) == 0 {
        end++
      }
    }
    unit := syntaxUnit{text: text[i:end], start: i, end: end, comment: comment}
    if comment {
      // The indentation and the line ends of a comment belong to the layout.
      lines := strings.Split(unit.text, "\n")
      for j := range lines {
        lines[j] = strings.TrimSpace(lines[j])
      }
      unit.text = strings.Join(lines, "\n")
    }
    visit(unit)
    i = end
  }
}

// syntaxSpace returns the size of the space or line end that text starts with.
func syntaxSpace(text string) int {
  if r, size := utf8.DecodeRuneInString(text); unicode.IsSpace(r) || r == '\ufeff' {
    return size
  }
  return 0
}

// isSyntaxWord reports whether c belongs to a name, a keyword or a number.
func isSyntaxWord(c byte) bool {
  return c >= 0x80 || c == '_' || c == '$' || c == '#' || c == '\\' ||
    '0' <= c && c <= '9' || 'a' <= c && c <= 'z' || 'A' <= c && c <= 'Z'
}
