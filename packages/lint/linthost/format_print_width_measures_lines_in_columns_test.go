package linthost

import (
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestFormatPrintWidthMeasuresLinesInColumns verifies the functions that turn
// source offsets into columns for the layout rules.
//
// Each reads one line around an offset. A tab reaches the next stop, a tab
// width that is not positive counts as two, and every ECMAScript line
// terminator ends a line.
//
//  1. Call each function on short lines with tabs, comments and separators.
//  2. Add offsets at both ends of the text.
//  3. Require the column, width or answer counted by hand.
//
// @evidence contracts/testing.md#behavioral-verification The functions are called directly because the rules above them round their results to a layout, which would hide a wrong column.
// @evidence contracts/testing.md#independent-expectations Every number is counted by hand on the written line.
// @evidence contracts/testing.md#distinguishing-cases A space before a tab tells stops from fixed widths, a line comment is not charged and a block comment is, and offsets lie at both ends of the text.
// @evidence contracts/testing.md#execution-ownership Pure functions over texts parsed in memory.
func TestFormatPrintWidthMeasuresLinesInColumns(t *testing.T) {
  parse := func(text string) *shimast.SourceFile { return parseSourceText(t, "/project/main.ts", text) }
  leadingColumn := func(file *shimast.SourceFile, pos, tab int) int {
    return newLineColumns(file, tab).at(pos)
  }
  trailingLineWidth := func(file *shimast.SourceFile, pos, tab int) int {
    columns := newLineColumns(file, tab)
    return columns.at(columns.textEnd(pos)) - columns.at(pos)
  }
  // Functions of a file, an offset and a tab width.
  for _, c := range []struct {
    name     string
    measure  func(*shimast.SourceFile, int, int) int
    text     string
    pos, tab int
    want     int
  }{
    {"leadingColumn", leadingColumn, "const x = 1;\n", 0, 2, 0},
    {"leadingColumn", leadingColumn, "const x = 1;\n", 13, 2, 0},
    {"leadingColumn", leadingColumn, "\t\tconst x = 1;\n", 2, 0, 4},
    {"leadingColumn", leadingColumn, "\t\tconst x = 1;\n", 2, -1, 4},
    {"leadingColumn", leadingColumn, " \tvalue", 2, 4, 4},
    {"leadingColumn", leadingColumn, "prior\n  value", 8, 2, 2},

    {"lineLeadingIndent", lineLeadingIndent, "\t\tconst x = 1;\n", 2, 0, 4},
    {"lineLeadingIndent", lineLeadingIndent, "\t\tconst x = 1;\n", 2, -1, 4},
    {"lineLeadingIndent", lineLeadingIndent, "\t\tconst x = 1;\n", 2, 4, 8},
    {"lineLeadingIndent", lineLeadingIndent, " \tvalue", 2, 4, 4},
    {"lineLeadingIndent", lineLeadingIndent, "  value + other", 10, 2, 2},
    {"lineLeadingIndent", lineLeadingIndent, "value", 0, 2, 0},

    {"trailingLineWidth", trailingLineWidth, "abc", 3, 2, 0},
    {"trailingLineWidth", trailingLineWidth, "", 0, 2, 0},
    {"trailingLineWidth", trailingLineWidth, "\tx", 0, 0, 3},
    {"trailingLineWidth", trailingLineWidth, "\tx", 0, -1, 3},
    {"trailingLineWidth", trailingLineWidth, " \tx", 0, 4, 5},
    // A tab behind a node reaches the next stop of the line, not of the node.
    {"trailingLineWidth", trailingLineWidth, "abc\t;", 3, 4, 2},
    {"trailingLineWidth", trailingLineWidth, ");   \n", 0, 2, 2},
    {"trailingLineWidth", trailingLineWidth, "; // trailing\n", 0, 2, 1},
    {"trailingLineWidth", trailingLineWidth, "a; // one // two\n", 1, 2, 1},
    {"trailingLineWidth", trailingLineWidth, "a; // one // two\n", 5, 2, 4},
    {"trailingLineWidth", trailingLineWidth, "   // only a comment\n", 0, 2, 0},
    {"trailingLineWidth", trailingLineWidth, "; /* tail */\n", 0, 2, 12},
    {"trailingLineWidth", trailingLineWidth, ";\nnext", 0, 2, 1},
    {"trailingLineWidth", trailingLineWidth, "x\rnext", 0, 2, 1},
    {"trailingLineWidth", trailingLineWidth, "x\r\nnext", 0, 2, 1},
    {"trailingLineWidth", trailingLineWidth, "x\u2028next", 0, 2, 1},
    {"trailingLineWidth", trailingLineWidth, "x\u2029next", 0, 2, 1},
  } {
    if got := c.measure(parse(c.text), c.pos, c.tab); got != c.want {
      t.Errorf("%s(%q, %d, %d): want %d, got %d", c.name, c.text, c.pos, c.tab, c.want, got)
    }
  }

  // The widest line, with columns before the first and behind the last.
  for _, c := range []struct {
    text                   string
    prefix, suffix, tab, w int
  }{
    {"", 0, 0, 2, 0},
    {"ab", 3, 4, 2, 9},
    {"abc\nx", 2, 7, 2, 8},
    {"abc\r\nx", 2, 7, 2, 8},
    {"abc\u2028x", 2, 7, 2, 8},
    {"abc\u2029x", 2, 7, 2, 8},
    {"\tab", 0, 0, 0, 4},
    {"\tab", 0, 0, -1, 4},
    {"\tab", 0, 0, 4, 6},
    {" \tab", 0, 0, 4, 6},
    {"a\tb", 2, 0, 4, 5},
  } {
    if got := maxLineWidth(c.text, c.prefix, c.suffix, c.tab); got != c.w {
      t.Errorf("maxLineWidth(%q, %d, %d, %d): want %d, got %d", c.text, c.prefix, c.suffix, c.tab, c.w, got)
    }
  }

  // The branch of a conditional indents its content by the marker.
  const branches = "x\n  ? foo()\n  : bar()\nplain\n"
  for _, c := range []struct {
    text      string
    pos, want int
  }{
    {branches, 0, 0}, {branches, 6, 2}, {branches, 14, 2}, {branches, 23, 0},
    {"\t? value", 3, 2}, {"?foo", 0, 0}, {":bar", 0, 0}, {"?\tfoo", 0, 0}, {"  plain", 0, 0}, {"", 0, 0},
  } {
    if got := ternaryArmIndentBonus(parse(c.text), c.pos); got != c.want {
      t.Errorf("ternaryArmIndentBonus(%q, %d): want %d, got %d", c.text, c.pos, c.want, got)
    }
  }

  // A line break inside a range, whose ends are clamped to the text.
  for _, c := range []struct {
    text       string
    start, end int
    want       bool
  }{
    {"hello\nworld", -5, 11, true}, {"hello\nworld", 0, 9999, true},
    {"hello\nworld", 0, 5, false}, {"hello\nworld", 0, 6, true},
    {"hello\nworld", 5, 5, false}, {"hello\nworld", 6, 5, false},
    {"hello world", -3, 11, false},
    {"a\rb", 0, 3, true}, {"a\u2028b", 0, 5, true}, {"a\u2029b", 0, 5, true},
  } {
    if got := sliceContainsNewline(c.text, c.start, c.end); got != c.want {
      t.Errorf("sliceContainsNewline(%q, %d, %d): want %v", c.text, c.start, c.end, c.want)
    }
  }
}
