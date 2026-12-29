package evidence

import (
  "sort"
  "strings"

  "github.com/yuin/goldmark/v2/ast"
  "github.com/yuin/goldmark/v2/parser"
  "github.com/yuin/goldmark/v2/text"
  "github.com/yuin/goldmark/v2/util"
)

// markdownLexicalLine keeps syntax visibility separate from original content.
// Heading preserves inline source on its opening line and masks continuations;
// Prose retains a non-whitespace sentinel for inline examples so a tag after
// one cannot become line-leading metadata. Neither view changes source offsets.
type markdownLexicalLine struct {
  Heading string
  Prose   string
}

// markdownRegion records a half-open range in the original UTF-8 source.
type markdownRegion struct {
  Start   int
  End     int
  Block   bool
  Comment bool
}

// markdownHybridParser adds the existing HTML/MDX example carriers to a
// CommonMark parse. It consumes the original reader instead of projecting or
// deleting bytes, so paragraph and container boundaries remain authoritative.
type markdownHybridParser struct {
  Source    string
  Protected []markdownRegion
  Owners    []markdownRegion
  Ends      map[ast.Node]int
}

// markdownHybridBlock is deliberately not an ast.Paragraph. Goldmark gives
// paragraphs its own continuation policy; this node owns example continuations
// while retaining original source segments for the standard inline parser.
var markdownHybridBlockKind = ast.NewNodeKind("EvidenceMarkdownExample")

type markdownHybridBlock struct{ ast.BaseBlock }

func (block *markdownHybridBlock) Kind() ast.NodeKind          { return markdownHybridBlockKind }
func (block *markdownHybridBlock) Dump(_ []byte) *ast.NodeDump { return ast.NewNodeDump(block, nil) }

// Free block parsers run after every registered trigger parser regardless of
// priority. Register every byte so an existing owner can precede fence/list/
// quote openers, and a new carrier can precede the ordinary HTML block parser.
var markdownHybridTriggers = func() []byte {
  triggers := make([]byte, 256)
  for index := range triggers {
    triggers[index] = byte(index)
  }
  return triggers
}()

func (scan *markdownHybridParser) Trigger() []byte { return markdownHybridTriggers }

func (scan *markdownHybridParser) ownerAt(position int) (markdownRegion, bool) {
  index := sort.Search(len(scan.Owners), func(index int) bool {
    return scan.Owners[index].End > position
  })
  if index < len(scan.Owners) && scan.Owners[index].Start <= position {
    return scan.Owners[index], true
  }
  return markdownRegion{}, false
}

func (scan *markdownHybridParser) protectedAt(position int) (markdownRegion, bool) {
  index := sort.Search(len(scan.Protected), func(index int) bool {
    return scan.Protected[index].End > position
  })
  if index < len(scan.Protected) && scan.Protected[index].Start <= position {
    region := scan.Protected[index]
    if _, owned := scan.ownerAt(region.Start); !owned {
      return region, true
    }
  }
  return markdownRegion{}, false
}

// findOwners records only lexical carriers outside earlier code and comments.
// A standard-parser code region beginning inside an already acquired hybrid
// carrier has no authority: the hybrid carrier owns those delimiter bytes.
func (scan *markdownHybridParser) findOwners(start int, end int) int {
  ownerEnd := start
  for cursor := start; cursor < end; {
    if owner, found := scan.ownerAt(cursor); found {
      ownerEnd = max(ownerEnd, owner.End)
      cursor = owner.End
      continue
    }
    if region, found := scan.protectedAt(cursor); found {
      cursor = region.End
      continue
    }
    if scan.Source[cursor] == '\\' && cursor+1 < len(scan.Source) {
      cursor += 2
      continue
    }
    next := markdownOpaqueEnd(scan.Source, cursor)
    if next > cursor {
      scan.Owners = append(scan.Owners, markdownRegion{Start: cursor, End: next})
      ownerEnd = max(ownerEnd, next)
      cursor = next
      continue
    }
    cursor++
  }
  return ownerEnd
}

func (scan *markdownHybridParser) Open(_ ast.Node, reader text.Reader, _ parser.Context) (ast.Node, parser.State) {
  _, segment := reader.PeekLine()
  end := scan.findOwners(segment.Start, segment.Stop)
  if end <= segment.Stop {
    return nil, parser.NoChildren
  }
  node := &markdownHybridBlock{}
  node.Init(node)
  node.AppendSource(segment)
  scan.Ends[node] = end
  reader.AdvanceToEOL()
  return node, parser.NoChildren
}

func (scan *markdownHybridParser) Continue(node ast.Node, reader text.Reader, _ parser.Context) parser.State {
  line, segment := reader.PeekLine()
  if util.IsBlank(line) || segment.Start >= scan.Ends[node] {
    return parser.Close
  }
  scan.Ends[node] = max(scan.Ends[node], scan.findOwners(segment.Start, segment.Stop))
  node.(ast.BlockNode).AppendSource(segment)
  reader.AdvanceToEOL()
  return parser.Continue | parser.NoChildren
}

func (scan *markdownHybridParser) Close(node ast.Node, _ text.Reader, _ parser.Context) {
  delete(scan.Ends, node)
}

func (scan *markdownHybridParser) CanInterruptParagraph() bool { return true }
func (scan *markdownHybridParser) CanAcceptIndentedLine() bool { return false }

// markdownHybridCarry reacquires a known owner after a paragraph/container
// boundary, before the bytes inside it can open an unrelated Markdown block.
// It never acquires new owners and therefore cannot steal ordinary code blocks.
type markdownHybridCarry struct{ Scan *markdownHybridParser }

func (carry *markdownHybridCarry) Trigger() []byte { return markdownHybridTriggers }
func (carry *markdownHybridCarry) Open(_ ast.Node, reader text.Reader, _ parser.Context) (ast.Node, parser.State) {
  line, segment := reader.PeekLine()
  owner, found := carry.Scan.ownerAt(segment.Start)
  if !found || owner.Start >= segment.Start || util.IsBlank(line) {
    return nil, parser.NoChildren
  }
  node := &markdownHybridBlock{}
  node.Init(node)
  node.AppendSource(segment)
  carry.Scan.Ends[node] = max(owner.End, carry.Scan.findOwners(segment.Start, segment.Stop))
  reader.AdvanceToEOL()
  return node, parser.NoChildren
}
func (carry *markdownHybridCarry) Continue(node ast.Node, reader text.Reader, context parser.Context) parser.State {
  return carry.Scan.Continue(node, reader, context)
}
func (carry *markdownHybridCarry) Close(node ast.Node, reader text.Reader, context parser.Context) {
  carry.Scan.Close(node, reader, context)
}
func (carry *markdownHybridCarry) CanInterruptParagraph() bool { return true }
func (carry *markdownHybridCarry) CanAcceptIndentedLine() bool { return true }

type markdownHybridInline struct{ Scan *markdownHybridParser }

func (inline *markdownHybridInline) Trigger() []byte { return []byte{' ', '<', '=', '`'} }

func (inline *markdownHybridInline) Parse(parent ast.Node, reader text.Reader, _ parser.Context) ast.Node {
  _, segment := reader.Position()
  owner, found := inline.Scan.ownerAt(segment.Start)
  if !found {
    return nil
  }
  source := parent.(ast.BlockNode).Source()
  end := min(owner.End, source[len(source)-1].Stop)
  start := segment.Start
  for line, segment := reader.PeekLine(); line != nil; line, segment = reader.PeekLine() {
    if end <= segment.Stop {
      reader.Advance(end - segment.Start)
      break
    }
    reader.AdvanceLine()
  }
  return ast.NewRawHTML(text.NewMultiLineValueFromIndex(text.NewIndex(start, end), text.IdentityDecoder))
}

// markdownParserRegions reads code positions from the maintained CommonMark
// parser. Containers and multiline spans use its original source positions.
func markdownParserRegions(source string, document ast.Node, comments bool) []markdownRegion {
  regions := []markdownRegion{}
  ast.Walk(document, func(node ast.Node, entering bool) (ast.WalkStatus, error) {
    if !entering {
      return ast.WalkContinue, nil
    }
    switch value := node.(type) {
    case *ast.CodeBlock:
      start, end := value.Pos(), value.Pos()
      for _, segment := range value.Value.Segments() {
        end = segment.Stop
      }
      start = strings.LastIndexByte(source[:start], '\n') + 1
      regions = append(regions, markdownRegion{Start: start, End: end, Block: true})
    case *ast.CodeSpan:
      indices := value.Value.Indices()
      if len(indices) != 0 {
        start, end := value.Pos(), indices[len(indices)-1].Stop
        for end < len(source) && source[end] == '`' {
          end++
        }
        regions = append(regions, markdownRegion{Start: start, End: end})
      }
    case *ast.HTMLBlock:
      if comments && value.HTMLBlockKind == ast.HTMLBlockKind2 {
        end, _ := markdownCommentEnd(source, value.Pos())
        regions = append(regions, markdownRegion{Start: value.Pos(), End: end, Comment: true})
      }
    case *ast.RawHTML:
      if comments && strings.HasPrefix(source[value.Pos():], "<!--") {
        indices := value.Value.Indices()
        if len(indices) != 0 {
          regions = append(regions, markdownRegion{Start: value.Pos(), End: indices[len(indices)-1].Stop, Comment: true})
        }
      }
    }
    return ast.WalkContinue, nil
  })
  sort.Slice(regions, func(left, right int) bool { return regions[left].Start < regions[right].Start })
  return regions
}

// markdownHybridDocument parses the document again with its example carriers,
// and returns the CommonMark parse itself when no carrier opens.
//
// The added parsers act only on an owner, and a line acquires one only where
// this scan of the whole document finds one too. A document without a carrier
// outside code and comments therefore parses to the same tree a second time.
func markdownHybridDocument(content string, baseline ast.Node) ast.Node {
  document, _ := markdownHybridRegions(content, baseline)
  return document
}

// markdownHybridRegions extracts code regions from baseline in one AST walk
// whenever no HTML/MDX hybrid carrier opens, re-parsing with hybrid extensions
// only when a carrier outside code and comments is found.
func markdownHybridRegions(content string, baseline ast.Node) (ast.Node, []markdownRegion) {
  if !strings.Contains(content, "<") && !strings.Contains(content, "={`") {
    return baseline, markdownParserRegions(content, baseline, false)
  }
  protected := markdownParserRegions(content, baseline, true)
  scan := &markdownHybridParser{Source: content, Protected: protected, Ends: map[ast.Node]int{}}
  if scan.findOwners(0, len(content)); len(scan.Owners) == 0 {
    return baseline, protected
  }
  scan.Owners = nil
  // All block entries share one receiver's ownership state. A known owner
  // resumes before new blocks; headings acquire carriers before ATX parsing,
  // and ordinary carriers acquire ownership after code and quote openers.
  hybrid := parser.New(parser.WithBlockParsers(
    util.Prioritized[parser.BlockParser](&markdownHybridCarry{Scan: scan}, 0),
    util.Prioritized[parser.BlockParser](&markdownHybridHeading{Scan: scan}, 590),
    util.Prioritized[parser.BlockParser](scan, 850),
  ), parser.WithInlineParsers(util.Prioritized[parser.InlineParser](&markdownHybridInline{Scan: scan}, 50))).Parse([]byte(content))
  return hybrid, markdownParserRegions(content, hybrid, false)
}

// scanMarkdownRegions gives every annotation consumer the same original-byte
// classification. A first parse preserves CommonMark ownership, and a second one
// adds the existing permissive MDX carriers through public parser extension APIs.
// No rendered text or normalized projection participates in source offsets.
func scanMarkdownRegions(content string, lines []string) ([]markdownLexicalLine, [][2]int) {
  _, regions := markdownHybridRegions(content, parser.New().Parse([]byte(content)))
  var code []byte
  for _, region := range regions {
    if region.Comment {
      continue
    }
    if code == nil {
      code = make([]byte, len(content))
    }
    kind := byte(1)
    if region.Block {
      kind = 2
    }
    for cursor := region.Start; cursor < region.End; cursor++ {
      code[cursor] = kind
    }
  }
  lexical := make([]markdownLexicalLine, len(lines))
  spans := [][2]int{}
  commentStart, commentEnd, commentClosed := -1, 0, false
  opaqueStart, opaqueEnd := 0, 0
  offset := 0
  for index, rawLine := range lines {
    line := strings.TrimSuffix(rawLine, "\r")
    var heading, prose []byte
    editProse := func() []byte {
      if prose == nil {
        prose = []byte(line)
      }
      return prose
    }
    editHeading := func() []byte {
      if heading == nil {
        heading = []byte(line)
      }
      return heading
    }
    mask := func(start, end int, structural bool) {
      p := editProse()
      for cursor := start; cursor < end; cursor++ {
        p[cursor] = ' '
      }
      if structural {
        h := editHeading()
        for cursor := start; cursor < end; cursor++ {
          h[cursor] = ' '
        }
      }
    }
    for cursor := 0; cursor < len(line); {
      if commentStart >= 0 {
        end := min(len(line), commentEnd-offset)
        mask(cursor, end, true)
        if commentStart < offset {
          editHeading()[cursor] = 'x'
        }
        cursor = end
        if commentClosed && offset+end == commentEnd {
          spans = append(spans, [2]int{commentStart, commentEnd})
          commentStart = -1
        }
        continue
      }
      if opaqueEnd > offset+cursor {
        end := min(len(line), opaqueEnd-offset)
        continuation := opaqueStart < offset
        mask(cursor, end, continuation)
        if continuation {
          editHeading()[cursor] = 'x'
        }
        editProse()[cursor] = 'x'
        cursor = end
        continue
      }
      if code != nil && code[offset+cursor] != 0 {
        kind := code[offset+cursor]
        end := cursor + 1
        for end < len(line) && code[offset+end] == kind {
          end++
        }
        mask(cursor, end, kind == 2)
        editProse()[cursor] = 'x'
        cursor = end
        continue
      }
      if line[cursor] == '\\' && cursor+1 < len(line) && strings.ContainsRune("!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~", rune(line[cursor+1])) {
        mask(cursor, cursor+2, false)
        editProse()[cursor] = 'x'
        cursor += 2
        continue
      }
      if strings.HasPrefix(line[cursor:], "<!--") {
        commentStart = offset + cursor
        commentEnd, commentClosed = markdownCommentEnd(content, commentStart)
        mask(cursor, cursor+4, true)
        cursor += 4
        continue
      }
      if end := markdownOpaqueEnd(content, offset+cursor); end > offset+cursor {
        opaqueStart, opaqueEnd = offset+cursor, end
        continue
      }
      cursor++
    }
    headingText, proseText := line, line
    if heading != nil {
      headingText = string(heading)
    }
    if prose != nil {
      proseText = string(prose)
    }
    lexical[index] = markdownLexicalLine{Heading: headingText, Prose: proseText}
    offset += len(rawLine) + 1
  }
  return lexical, spans
}

type markdownHybridHeading struct {
  Scan *markdownHybridParser
}

func (heading *markdownHybridHeading) Trigger() []byte { return []byte{'#'} }
func (heading *markdownHybridHeading) Open(parent ast.Node, reader text.Reader, context parser.Context) (ast.Node, parser.State) {
  line, segment := reader.PeekLine()
  if _, _, found := markdownHeading(string(line)); !found {
    return nil, parser.NoChildren
  }
  node, state := heading.Scan.Open(parent, reader, context)
  if node != nil {
    // An ATX heading owns exactly one source line. Its rendered carrier may
    // continue, but backticks in the heading cannot pair with the next block.
    heading.Scan.Ends[node] = segment.Stop
  }
  return node, state
}
func (heading *markdownHybridHeading) Continue(node ast.Node, reader text.Reader, context parser.Context) parser.State {
  return heading.Scan.Continue(node, reader, context)
}
func (heading *markdownHybridHeading) Close(node ast.Node, reader text.Reader, context parser.Context) {
  heading.Scan.Close(node, reader, context)
}
func (heading *markdownHybridHeading) CanInterruptParagraph() bool { return true }
func (heading *markdownHybridHeading) CanAcceptIndentedLine() bool { return false }

// markdownOpaqueEnd consumes supported HTML syntax and template attributes with
// quote-aware original-byte boundaries. An unclosed rendered owner retains its
// suffix, matching the existing permissive Markdown/MDX documentation contract.
func markdownOpaqueEnd(content string, start int) int {
  if strings.HasPrefix(content[start:], "={`") {
    return markdownTemplateEnd(content, start+3)
  }
  if content[start] != '<' || start+1 >= len(content) {
    return start
  }
  cursor := start + 1
  closing := content[cursor] == '/'
  if closing {
    cursor++
  }
  name := cursor
  for cursor < len(content) && (content[cursor] >= 'a' && content[cursor] <= 'z' || content[cursor] >= 'A' && content[cursor] <= 'Z' || cursor > name && (content[cursor] >= '0' && content[cursor] <= '9' || content[cursor] == '-' || content[cursor] == ':')) {
    cursor++
  }
  if cursor == name {
    return start
  }
  if cursor < len(content) && !strings.ContainsRune(" \t\r\n/>", rune(content[cursor])) {
    return start
  }
  pre := !closing && strings.EqualFold(content[name:cursor], "pre")
  end, closed := markdownTagEnd(content, cursor)
  if !closed && (!pre || end < len(content)) {
    return start
  }
  if pre {
    for probe := end; probe+6 <= len(content); probe++ {
      if strings.EqualFold(content[probe:probe+6], "</pre>") {
        return probe + 6
      }
    }
    return len(content)
  }
  return end
}

// markdownCommentEnd returns the byte after the HTML comment that opens at
// start, and whether the comment closes at all. One that does not runs to the end
// of the content.
//
// The closing marker of an empty comment may overlap its opening one. A CommonMark
// HTML block may retain unrelated text from the closing line, so its own end does
// not answer this.
func markdownCommentEnd(content string, start int) (int, bool) {
  body := start + len("<!--")
  for _, overlapping := range []string{">", "->"} {
    if strings.HasPrefix(content[body:], overlapping) {
      return body + len(overlapping), true
    }
  }
  if closing := strings.Index(content[body:], "-->"); closing >= 0 {
    return body + closing + 3, true
  }
  return len(content), false
}

// markdownTagEnd returns the byte after the HTML tag whose attributes begin at
// cursor, and whether the tag closes at all. A `>` inside a quoted attribute or a
// template attribute does not close it. A tag that does not close ends at the `<`
// that opens another one, or at the end of the content.
func markdownTagEnd(content string, cursor int) (int, bool) {
  quote := byte(0)
  for cursor < len(content) {
    char := content[cursor]
    switch {
    case quote != 0:
      if char == quote {
        quote = 0
      }
      cursor++
    case char == '\'' || char == '"':
      quote = char
      cursor++
    case strings.HasPrefix(content[cursor:], "={`"):
      cursor = markdownTemplateEnd(content, cursor+3)
    case char == '>':
      return cursor + 1, true
    case char == '<':
      return cursor, false
    default:
      cursor++
    }
  }
  return len(content), false
}

func markdownTemplateEnd(content string, from int) int {
  for cursor := from; cursor < len(content); cursor++ {
    if content[cursor] == '\\' && cursor+1 < len(content) {
      cursor++
    } else if strings.HasPrefix(content[cursor:], "`}") {
      return cursor + 2
    }
  }
  return len(content)
}
