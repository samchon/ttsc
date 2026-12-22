package linthost

import (
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestPrintHelpersStayInsideTheSource verifies what the helpers of the node
// printers read from a source, and that a range outside it yields nothing.
//
//  1. Copy ranges inside the source and ranges that start before, end behind or
//     run backwards.
//  2. Ask for a blank line between offsets with two breaks, one break and none.
//  3. Look for a comment and copy a node, with the whole source and with one cut
//     short of the node.
//  4. Ask whether nodes span lines, a list misses an entry and which indentation
//     holds without a tab width.
//  5. Look for the brackets of type arguments, with and without a list.
//  6. Make a context without a width and one with it.
//
// @evidence contracts/testing.md#behavioral-verification The values the printers put together are compared, and a missed bound would panic.
// @evidence contracts/testing.md#independent-expectations The offsets are counted by hand in the literal sources.
// @evidence contracts/testing.md#distinguishing-cases Every range that yields nothing stands beside one on the same source that yields text or a verdict.
// @evidence contracts/testing.md#execution-ownership The sources are parsed in this process, without a disk, checker or child process.
func TestPrintHelpersStayInsideTheSource(t *testing.T) {
  for _, c := range []struct {
    start, end int
    want       string
  }{{1, 4, "ell"}, {0, 5, "hello"}, {2, 2, ""}, {-1, 3, ""}, {3, 1, ""}, {0, 6, ""}} {
    if got := verbatimRange("hello", c.start, c.end).Text; got != c.want {
      t.Errorf("range %d to %d: want %q, got %q", c.start, c.end, c.want, got)
    }
  }

  for _, c := range []struct {
    src       string
    end, next int
    want      bool
  }{{"a;\n\nb;\n", 2, 2, true}, {"a;\r\n\r\nb;\n", 2, 2, true}, {"a;\nb;\n", 2, 2, false}, {"a;\r\nb;\n", 2, 2, false}, {"a;\n\nb;\n", -1, 2, false}, {"a;\n\nb;\n", 5, 1, false}} {
    if got := blankLineBetweenStatements(c.src, c.end, c.next); got != c.want {
      t.Errorf("blank line of %q from %d to %d: got %v", c.src, c.end, c.next, got)
    }
  }

  const src = "{ /* c */ }\n"
  file := parseTS(t, src)
  block := firstNodeOfKind(t, file, shimast.KindBlock)
  whole := NewPrintContext(file, PrintOptions{PrintWidth: 80})
  cut := &PrintContext{File: file, Source: src[:9]}
  if !blockHasNonStatementComment(whole, block, []*shimast.Node{nil}) || blockHasNonStatementComment(cut, block, nil) {
    t.Error("a comment counts only in a source that holds the whole block")
  }
  if got := verbatim(whole, block).Text; got != "{ /* c */ }" {
    t.Errorf("copy of the block: got %q", got)
  }
  if !verbatim(cut, block).IsNil() || !verbatim(whole, nil).IsNil() {
    t.Error("a node outside the source and a missing one have no text")
  }

  lines := parseTS(t, "x = {\n  a: 1,\n};\n")
  ctx := NewPrintContext(lines, PrintOptions{PrintWidth: 80, TabWidth: 4})
  if !nodeSpansMultipleLines(ctx, firstNodeOfKind(t, lines, shimast.KindObjectLiteralExpression)) ||
    nodeSpansMultipleLines(ctx, firstNodeOfKind(t, lines, shimast.KindNumericLiteral)) ||
    nodeSpansMultipleLines(ctx, nil) {
    t.Error("only the object spans several lines")
  }
  if ctx.indentUnit() != 4 || whole.indentUnit() != 2 {
    t.Errorf("indentation: want 4 and the default 2, got %d and %d", ctx.indentUnit(), whole.indentUnit())
  }

  list := &shimast.NodeList{Nodes: []*shimast.Node{block}}
  damaged := &shimast.NodeList{Nodes: []*shimast.Node{block, nil}}
  if hasNilEntry(nil) || hasNilEntry(list) || !hasNilEntry(damaged) {
    t.Error("only the second list misses an entry")
  }
  if !Join(Text(", "), nil).IsNil() {
    t.Error("joining nothing prints nothing")
  }

  const generic = "f<A>(b);\n"
  types := parseTS(t, generic).Statements.Nodes[0].AsExpressionStatement().Expression.AsCallExpression().TypeArguments
  for _, c := range []struct {
    name       string
    src        string
    list       *shimast.NodeList
    start, end int
  }{
    {"brackets", generic, types, 1, 4},
    {"no list", generic, nil, -1, -1},
    {"no entry", generic, &shimast.NodeList{}, -1, 4},
    {"a missing entry", generic, &shimast.NodeList{Nodes: []*shimast.Node{nil}}, -1, 4},
    {"no bracket", "f(b);\n", &shimast.NodeList{Nodes: []*shimast.Node{{}}}, -1, 0},
  } {
    if start, end := typeArgsStart(c.src, c.list), typeArgsEnd(c.src, c.list); start != c.start || end != c.end {
      t.Errorf("type arguments with %s: want %d to %d, got %d to %d", c.name, c.start, c.end, start, end)
    }
  }

  options := PrintOptions{TabWidth: 8, UseTabs: true, EndOfLine: "crlf", TrailingComma: "none", StartingColumn: 5, BaseIndent: 4}
  defaults := PrintOptions{PrintWidth: 80, TabWidth: 2, EndOfLine: "lf", TrailingComma: "all"}
  if got := NewPrintContext(file, options); got.Opts != defaults || got.File != file || got.Source != src {
    t.Errorf("no width: want the source and every default, got %+v", got.Opts)
  }
  options.PrintWidth = 90
  if got := NewPrintContext(file, options); got.Opts != options {
    t.Errorf("a width keeps every option: got %+v", got.Opts)
  }
}
