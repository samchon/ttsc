package lspserver

import (
  "slices"
  "strings"
)

// documentLines is the live text of one open document, kept by line.
//
// An editor sends one edit per keystroke. Kept as one string, the text was
// copied whole for each of them and scanned from its start to find the edited
// position. By line, an edit builds only the lines it touches, and the whole
// text is put together when something asks for it.
type documentLines struct {
  // lines holds every line with its own ending. The last one has none, and is
  // empty when the text ends with a line ending.
  lines []string

  // size counts the bytes of the whole document.
  size int

  // text is the whole document while whole is set. An edit clears both.
  text  string
  whole bool
}

func newDocumentLines(text string) *documentLines {
  return &documentLines{lines: splitDocumentLines(text), size: len(text), text: text, whole: true}
}

// splitDocumentLines cuts text after every "\n", "\r\n" and lone "\r", the line
// endings LSP counts. The pieces share the bytes of text.
func splitDocumentLines(text string) []string {
  lines := make([]string, 0, strings.Count(text, "\n")+1)
  start := 0
  for at := 0; at < len(text); at++ {
    switch text[at] {
    case '\r':
      if at+1 < len(text) && text[at+1] == '\n' {
        at++
      }
    case '\n':
    default:
      continue
    }
    lines = append(lines, text[start:at+1])
    start = at + 1
  }
  return append(lines, text[start:])
}

// String returns the whole text. The lines then share its bytes, so the text
// they were cut from before is not kept beside it.
func (d *documentLines) String() string {
  if d.whole {
    return d.text
  }
  d.text = strings.Join(d.lines, "")
  d.whole = true
  start := 0
  for index, line := range d.lines {
    d.lines[index] = d.text[start : start+len(line)]
    start += len(line)
  }
  return d.text
}

// linePrefix returns the text between the start of a position's line and the
// position. It reports false for a position outside the document, under the
// rules of lspPositionToByteOffset.
//
// A completion trigger is matched against this text. It stops at the line start
// because a trigger is line-local by construction: a corpus that could match
// across lines would need the enclosing declaration, which the proxy does not
// have.
func (d *documentLines) linePrefix(position lspPositionWire) (string, bool) {
  if position.Line < 0 || position.Line >= len(d.lines) {
    return "", false
  }
  line := d.lines[position.Line]
  end, ok := lspPositionToByteOffset(line, lspPositionWire{Character: position.Character})
  if !ok {
    return "", false
  }
  return line[:end], true
}

// replace puts text in the place of a range. It reports false, and changes
// nothing, for a range that is not in the document.
func (d *documentLines) replace(target lspRangeWire, text string) bool {
  before, okStart := d.linePrefix(target.Start)
  removed, okEnd := d.linePrefix(target.End)
  first, last := target.Start.Line, target.End.Line
  if !okStart || !okEnd || first > last || (first == last && len(before) > len(removed)) {
    return false
  }
  edited := before + text + d.lines[last][len(removed):]
  // A "\r" before the edit and a "\n" at its start are one line ending. They
  // cannot meet behind it: the last line keeps its own ending, and a line that
  // ends with a lone "\r" is never followed by "\n".
  if first > 0 && strings.HasPrefix(edited, "\n") && strings.HasSuffix(d.lines[first-1], "\r") {
    first--
    edited = d.lines[first] + edited
  }
  d.size += len(edited)
  for _, line := range d.lines[first : last+1] {
    d.size -= len(line)
  }
  lines := splitDocumentLines(edited)
  if last+1 < len(d.lines) {
    // The edit ends with the ending of its last line, and the document goes on.
    lines = lines[:len(lines)-1]
  }
  d.lines = slices.Replace(d.lines, first, last+1, lines...)
  d.text, d.whole = "", false
  return true
}
