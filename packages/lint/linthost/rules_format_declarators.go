package linthost

import (
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

// severalDeclarators returns the declarators of a variable statement that has
// more than one, and nil for every other node. Prettier indents them all by one
// level, the first one too. The head of a `for` is no statement and keeps its
// line.
func severalDeclarators(statement *shimast.Node) []*shimast.Node {
  if statement == nil || statement.Kind != shimast.KindVariableStatement {
    return nil
  }
  declarators := statement.AsVariableStatement().DeclarationList.AsVariableDeclarationList().Declarations.Nodes
  if len(declarators) < 2 {
    return nil
  }
  return declarators
}

// assignsDeclarator reports whether one of the declarators has a value, which
// gives each of them a line at any width.
func assignsDeclarator(declarators []*shimast.Node) bool {
  return slices.ContainsFunc(declarators, func(declarator *shimast.Node) bool { return declarator.Initializer() != nil })
}

// declaratorsPart reports whether each declarator behind the first one begins a
// line. Without a value they do so when one of them spans lines or when their
// common line is too long.
func declaratorsPart(file *shimast.SourceFile, columns *lineColumns, width int, declarators []*shimast.Node) bool {
  if len(declarators) == 0 {
    return false
  }
  if assignsDeclarator(declarators) || slices.ContainsFunc(declarators, func(declarator *shimast.Node) bool {
    return spansLines(file, shimscanner.SkipTrivia(file.Text(), declarator.Pos()), declarator.End())
  }) {
    return true
  }
  first, last := declarators[0], declarators[len(declarators)-1]
  return !spansLines(file, first.Pos(), last.End()) && columns.at(columns.textEnd(last.End())) > width
}

// sharesDeclaratorLine reports whether a declarator stands on one line with the
// one in front of it or behind it.
func sharesDeclaratorLine(file *shimast.SourceFile, declarators []*shimast.Node, declarator *shimast.Node) bool {
  index := slices.Index(declarators, declarator)
  together := func(behind int) bool {
    return behind > 0 && behind < len(declarators) &&
      !spansLines(file, declarators[behind-1].End(), shimscanner.SkipTrivia(file.Text(), declarators[behind].Pos()))
  }
  return together(index) || together(index+1)
}

// besideFirstDeclarator reports whether pos, a place in node, stands on the line
// where the first of several declarators begins. What breaks there hangs one level
// deeper than the statement. The statements of a function in the declarator have
// lines of their own.
func besideFirstDeclarator(file *shimast.SourceFile, node *shimast.Node, pos int) bool {
  for ; node != nil && node.Kind != shimast.KindBlock; node = node.Parent {
    if node.Kind != shimast.KindVariableDeclaration {
      continue
    }
    if declarators := severalDeclarators(node.Parent.Parent); len(declarators) > 0 {
      return declarators[0] == node && !spansLines(file, shimscanner.SkipTrivia(file.Text(), node.Pos()), pos)
    }
  }
  return false
}

// hangingIndent returns the column from which the broken lines of node hang when
// node begins at pos.
func hangingIndent(file *shimast.SourceFile, node *shimast.Node, pos, tabWidth int) int {
  indent := lineLeadingIndent(file, pos, tabWidth)
  if besideFirstDeclarator(file, node, pos) {
    indent += tabWidth
  }
  return indent
}

// declaratorBreaks returns the edits that give every declarator behind the first
// one a line, one level below its statement.
func declaratorBreaks(ctx *Context, list statementList, statement *shimast.Node, layout formatLayout) []TextEdit {
  file, src := ctx.File, ctx.File.Text()
  declarators := severalDeclarators(statement)
  if !declaratorsPart(file, lineColumnsOf(ctx, layout.TabWidth), layout.PrintWidth, declarators) {
    return nil
  }
  indent := layout.indent(list.depth + 1)
  if statementIndentCeded(file, statement) {
    // The line of the statement says where it stands, once it has one.
    start := leadingCommentOnLine(src, statement.Pos(), shimscanner.SkipTrivia(src, statement.Pos()))
    if !beginsLine(file, start) {
      return nil
    }
    indent = src[lineStartOffset(file, start):start] + layout.indent(1)
  }
  width := displayWidthFromColumn(indent, layout.TabWidth, 0)
  var edits []TextEdit
  for i, declarator := range declarators[1:] {
    gap, ok := declaratorGap(file, declarators[i], declarator, layout.eol+indent)
    if !ok {
      continue
    }
    start := shimscanner.SkipTrivia(src, declarator.Pos())
    edits = append(edits, gap)
    edits = append(edits, shiftLines(ctx, start, declarator.End(), width-lineLeadingIndent(file, start, layout.TabWidth), layout)...)
  }
  return edits
}

// declaratorGap returns the edit that puts text, a line break and its
// indentation, in front of a declarator, and false when the gap needs none.
//
// Without a comment the whole gap is known, so a comma in front of the declarator
// moves behind the previous one. A comment keeps its place: one on the line of the
// declarator moves with it.
func declaratorGap(file *shimast.SourceFile, previous, declarator *shimast.Node, text string) (TextEdit, bool) {
  src := file.Text()
  start := shimscanner.SkipTrivia(src, declarator.Pos())
  if !gapHasComment(src, previous.End(), start) {
    edit := TextEdit{Pos: previous.End(), End: start, Text: "," + text}
    return edit, src[edit.Pos:edit.End] != edit.Text
  }
  first := leadingCommentOnLine(src, declarator.Pos(), start)
  blanks := blanksBefore(src, first)
  if blanks == lineStartOffset(file, first) {
    edit := TextEdit{Pos: blanks, End: first, Text: strings.TrimLeft(text, "\r\n")}
    return edit, src[edit.Pos:edit.End] != edit.Text
  }
  // A comma that begins its line stays beside the declarator.
  if blanks != declarator.Pos() || beginsLine(file, blanks-1) {
    return TextEdit{}, false
  }
  return TextEdit{Pos: blanks, End: first, Text: text}, true
}
