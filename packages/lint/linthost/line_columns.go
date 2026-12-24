package linthost

import (
  "sort"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

// lineStartOffset returns where the line that holds pos begins. The compiler
// keeps the line starts of a file, so a long line costs no more than a short
// one.
func lineStartOffset(file *shimast.SourceFile, pos int) int {
  if pos <= 0 {
    return 0
  }
  starts := shimscanner.GetECMALineStarts(file)
  return int(starts[shimscanner.ComputeLineOfPosition(starts, min(pos, len(file.Text())))])
}

// columnMarkDistance is how many bytes of a line lie between two marks.
const columnMarkDistance = 64

// lineColumns answers at which column a byte of a file stands. It measures a
// line once and keeps a mark every columnMarkDistance bytes, so that a node far
// inside a generated line does not have the line read again from its start.
type lineColumns struct {
  file     *shimast.SourceFile
  tabWidth int
  // lines holds the measured lines by the offset of their first byte.
  lines map[int]*measuredLine
  // read counts the bytes measured so far.
  read int
}

// measuredLine is what one reading of a line leaves.
type measuredLine struct {
  // marks begin with the first byte of the line at column zero.
  marks []columnMark
  // tails are the places where the code behind a node can end: each `//`, and
  // the line break or the end of the text.
  tails []lineTail
}

type columnMark struct{ pos, column int }

// lineTail is one such place, with the end of the last text in front of it.
type lineTail struct{ pos, textEnd int }

type lineColumnsKey struct{ tabWidth int }

// lineColumnsOf returns the columns that the rules of one file walk share.
func lineColumnsOf(ctx *Context, tabWidth int) *lineColumns {
  key := lineColumnsKey{tabWidth}
  if cached, ok := ctx.fileValue(key); ok {
    return cached.(*lineColumns)
  }
  columns := newLineColumns(ctx.File, tabWidth)
  ctx.setFileValue(key, columns)
  return columns
}

func newLineColumns(file *shimast.SourceFile, tabWidth int) *lineColumns {
  return &lineColumns{file: file, tabWidth: tabWidth, lines: map[int]*measuredLine{}}
}

// at returns the column of the byte at pos, which begins or ends a token.
func (c *lineColumns) at(pos int) int {
  marks := c.line(pos).marks
  mark := marks[sort.Search(len(marks), func(i int) bool { return marks[i].pos > pos })-1]
  return mark.column + c.width(mark, pos)
}

// textEnd returns where the text behind a node that ends at pos ends on its
// line. A `//` comment is left out, because Prettier lets it trail past the
// print width, and so are blanks at the end.
func (c *lineColumns) textEnd(pos int) int {
  tails := c.line(pos).tails
  tail := tails[sort.Search(len(tails)-1, func(i int) bool { return tails[i].pos >= pos })]
  return max(pos, tail.textEnd)
}

// width measures from a mark to pos.
func (c *lineColumns) width(from columnMark, pos int) int {
  c.read += pos - from.pos
  return displayWidthFromColumn(c.file.Text()[from.pos:pos], c.tabWidth, from.column)
}

func (c *lineColumns) line(pos int) *measuredLine {
  start := lineStartOffset(c.file, pos)
  if known := c.lines[start]; known != nil {
    return known
  }
  src := c.file.Text()
  mark := columnMark{pos: start}
  line := &measuredLine{marks: []columnMark{mark}}
  end, textEnd := start, start
  for ; end < len(src) && sourceLineBreakSize(src, end) == 0; end++ {
    if src[end] == '/' && end+1 < len(src) && src[end+1] == '/' {
      line.tails = append(line.tails, lineTail{end, textEnd})
    }
    // No emoji sequence continues with an ASCII byte, so the text on both sides
    // of one is as wide apart as it is together.
    if end-mark.pos >= columnMarkDistance && src[end] < 0x80 {
      mark = columnMark{end, mark.column + c.width(mark, end)}
      line.marks = append(line.marks, mark)
    }
    if src[end] != ' ' && src[end] != '\t' {
      textEnd = end + 1
    }
  }
  c.read += end - start
  line.tails = append(line.tails, lineTail{end, textEnd})
  c.lines[start] = line
  return line
}
