// This file decides whether a formatted text still says what its source said.
//
// A format rule may move text, and it owns commas, semicolons, parentheses and
// quotes. Everything else has to stay, whatever a rule made of a syntax its
// author did not think of. The formatter therefore compares a changed file with
// its source once, and keeps the source when they differ.
package linthost

import (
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

// jsdocTagName finds what format/jsdoc may rename inside a comment.
var jsdocTagName = regexp.MustCompile(`@[A-Za-z]+`)

// syntaxChange describes what the named format rules lost, added or reordered
// between two trees of a file, or returns "".
//
// Commas, semicolons and parentheses are the punctuation a formatter owns, so
// the tree alone answers for them. The rules that sort declarations may reorder
// and merge whole ones, which leaves the set of the units and nodes. The rule
// for JSDoc may rename a tag.
func syntaxChange(before, after *shimast.SourceFile, rules map[string]struct{}) string {
  _, imports := rules[formatSortImports{}.Name()]
  _, exports := rules[formatSortExports{}.Name()]
  _, tags := rules[formatJSDoc{}.Name()]
  sorts := imports || exports

  units := func(file *shimast.SourceFile) []string {
    var texts []string
    for _, unit := range syntaxUnits(file) {
      switch {
      case unit.comment && tags:
        texts = append(texts, jsdocTagName.ReplaceAllString(unit.text, "@"))
      case unit.text == "" || !strings.Contains(",;()", unit.text):
        texts = append(texts, unit.text)
      }
    }
    if sorts {
      slices.Sort(texts)
      texts = slices.Compact(texts)
    }
    return texts
  }
  nodes := func(file *shimast.SourceFile) []syntaxNode {
    tree := syntaxTree(file)
    if sorts {
      slices.SortFunc(tree, func(a, b syntaxNode) int {
        if a.depth != b.depth {
          return a.depth - b.depth
        }
        return int(a.kind) - int(b.kind)
      })
      tree = slices.Compact(tree)
    }
    return tree
  }
  if change := firstSyntaxChange("text", units(before), units(after)); change != "" {
    return change
  }
  return firstSyntaxChange("node", nodes(before), nodes(after))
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

// syntaxUnits splits a parsed file into its comments, literals, words and
// punctuation characters. The parser gives the literals, since only it knows
// where a template, a regular expression or JSX text ends. A string stands for
// its value, whatever quotes and escapes spell it.
func syntaxUnits(file *shimast.SourceFile) []syntaxUnit {
  text := file.Text()
  var literals []syntaxUnit
  var collect func(*shimast.Node) bool
  collect = func(node *shimast.Node) bool {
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
    node.ForEachChild(collect)
    return false
  }
  file.AsNode().ForEachChild(collect)
  slices.SortStableFunc(literals, func(a, b syntaxUnit) int { return a.start - b.start })

  var units []syntaxUnit
  for i := 0; i < len(text); {
    // A node that JSDoc declares lies inside a comment already passed.
    for len(literals) > 0 && literals[0].start < i {
      literals = literals[1:]
    }
    if len(literals) > 0 && literals[0].start == i {
      units = append(units, literals[0])
      i = literals[0].end
      continue
    }
    rest, end := text[i:], i+1
    comment := false
    switch {
    case syntaxSpace(rest) > 0:
      i += syntaxSpace(rest)
      continue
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
    units = append(units, unit)
    i = end
  }
  return units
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

// syntaxTree lists the depth and kind of every node. Grouping parentheses and
// empty statements do not count, and a property name counts the same with and
// without quotes. An empty statement that is a body still shows, since the next
// statement would take its place and its depth.
func syntaxTree(file *shimast.SourceFile) []syntaxNode {
  var tree []syntaxNode
  var walk func(node, parent *shimast.Node, depth int)
  walk = func(node, parent *shimast.Node, depth int) {
    switch node.Kind {
    case shimast.KindParenthesizedExpression, shimast.KindEmptyStatement, shimast.KindSemicolonClassElement:
    default:
      kind := node.Kind
      if kind == shimast.KindStringLiteral && parent != nil && parent.Name() == node {
        kind = shimast.KindIdentifier
      }
      tree = append(tree, syntaxNode{depth: depth, kind: kind})
      depth++
    }
    node.ForEachChild(func(child *shimast.Node) bool {
      walk(child, node, depth)
      return false
    })
  }
  for _, statement := range file.Statements.Nodes {
    walk(statement, nil, 0)
  }
  return tree
}
