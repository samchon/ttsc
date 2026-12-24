package linthost

import "testing"

// TestPrintEngineMeasuresDocuments verifies the exact width the engine finds for
// a document on one line, and for its first line when it breaks.
//
//  1. Measure each document in the width it needs and in one column less.
//  2. Flatten it, and require one line of the same width.
//  3. Require that what cannot stand on one line fits no width and has no flat
//     form.
//
// @evidence contracts/testing.md#behavioral-verification The verdicts of fits, fitsFirstLine and flatten are compared, by which Print chooses a layout.
// @evidence contracts/testing.md#independent-expectations The widths are counted by hand from the literal texts.
// @evidence contracts/testing.md#distinguishing-cases Each width is tested with its neighbor below, and a line in a group that can be flat counts while an exposed one ends the measure.
// @evidence contracts/testing.md#execution-ownership The documents are built and measured in this process, without a source, disk or child process.
func TestPrintEngineMeasuresDocuments(t *testing.T) {
  forced := Group(Text("ab"), Line(), Text("c"))
  forced.Break = true
  tail := Text("cdef")
  // broken marks a document that cannot stand on one line.
  const broken = -1
  for _, c := range []struct {
    name        string
    doc         Doc
    flat, first int
  }{
    {name: "nothing", doc: Doc{}, flat: 0, first: 0},
    {name: "text", doc: Text("ab"), flat: 2, first: 2},
    {name: "text of several lines", doc: Text("ab\ncdef"), flat: broken, first: 2},
    {name: "line", doc: Concat(Text("ab"), Line(), tail), flat: 7, first: 2},
    {name: "softline", doc: Concat(Text("ab"), Softline(), tail), flat: 6, first: 2},
    {name: "hardline", doc: Concat(Text("ab"), Hardline(), tail), flat: broken, first: 2},
    {name: "literalline", doc: Concat(Text("ab"), Literalline(), tail), flat: broken, first: 2},
    {name: "flat group", doc: Concat(Group(Text("a"), Line(), Text("b")), tail), flat: 7, first: 7},
    {name: "group with a break", doc: Concat(Group(Text("a"), Line(), Text("b"), Hardline()), tail), flat: broken, first: 1},
    {name: "forced group", doc: Concat(forced, tail), flat: broken, first: 2},
    {name: "alternatives", doc: IfBreak(Text("abc"), Text("a")), flat: 1, first: 3},
    {name: "options", doc: ConditionalGroup(Text("ab"), tail), flat: 2, first: 2},
    {name: "no option", doc: ConditionalGroup(), flat: 0, first: 0},
    {name: "indentation", doc: Indent(4, Align(Text("ab"))), flat: 2, first: 2},
    {name: "fill", doc: Fill(Text("a,"), Line(), Text("b")), flat: 4, first: 2},
  } {
    if !fitsFirstLine(c.doc, c.first) || fitsFirstLine(c.doc, c.first-1) {
      t.Errorf("%s: the first line needs %d columns", c.name, c.first)
    }
    flat, ok := flatten(c.doc)
    if c.flat == broken {
      if ok || fits(c.doc, 80) {
        t.Errorf("%s: cannot stand on one line", c.name)
      }
      continue
    }
    if !fits(c.doc, c.flat) || fits(c.doc, c.flat-1) {
      t.Errorf("%s: one line needs %d columns", c.name, c.flat)
    }
    if got := Print(flat, PrintOptions{PrintWidth: 1}); !ok || hasLineBreak(got) || displayWidth(got) != c.flat {
      t.Errorf("%s: the flat form is one line of %d columns, got %q and %v", c.name, c.flat, got, ok)
    }
  }
}
