package linthost

import "testing"

// TestChangedSyntaxLeavesOutEqualStatements verifies which text the comparison
// of a formatted file reads, because reading every statement again for one that
// changed cost a fifth of a format.
//
//  1. Pair a source with a text that differs in one place or in none.
//  2. Require the part of each that is left between the equal statements.
//  3. Let JSDoc declare a statement inside a comment, and require that the
//     comment is never cut.
//
// @evidence contracts/testing.md#behavioral-verification The function that selects what syntaxChange reads gets two parsed files.
// @evidence contracts/testing.md#independent-expectations The parts are written by hand from the statements that differ.
// @evidence contracts/testing.md#distinguishing-cases A change stands first, between, last, after every statement and nowhere. A part that is too large repeats the work, and one that is too small hides a loss.
// @evidence contracts/testing.md#execution-ownership Each pair costs two parses in this process.
func TestChangedSyntaxLeavesOutEqualStatements(t *testing.T) {
  runBesideOthers(t)
  for _, row := range []struct {
    name, path, before, after string
    old, new                  string
  }{
    {name: "first", path: "/a.ts", before: "a\nb;\nc;\n", after: "a;\nb;\nc;\n", old: "a", new: "a;"},
    {name: "between", path: "/a.ts", before: "a;\nb\nc;\n", after: "a;\nb;\nc;\n", old: "\nb", new: "\nb;"},
    {name: "last", path: "/a.ts", before: "a;\nb;\nc", after: "a;\nb;\nc;\n", old: "\nc", new: "\nc;\n"},
    {name: "tail", path: "/a.ts", before: "a;\n// b", after: "a;\n", old: "\n// b", new: "\n"},
    {name: "removed", path: "/a.ts", before: "a;\na;\nb;", after: "a;\nb;", old: "\na;", new: ""},
    {name: "none", path: "/a.ts", before: "a;\nb;\n", after: "a;\nb;\n", old: "\n", new: "\n"},
    {
      name: "behind a declaring comment", path: "/a.js",
      before: "/** @typedef {'x'} A */\na;\nb", after: "/** @typedef {'x'} A */\na;\nb;",
      old: "/** @typedef {'x'} A */\na;\nb", new: "/** @typedef {'x'} A */\na;\nb;",
    },
    {
      name: "before a declaring comment", path: "/a.js",
      before: "a\n/** @typedef {'x'} A */\nb;\nc;", after: "a;\n/** @typedef {'x'} A */\nb;\nc;",
      old: "a\n/** @typedef {'x'} A */\nb;", new: "a;\n/** @typedef {'x'} A */\nb;",
    },
  } {
    old, new := changedSyntax(parseSourceText(t, row.path, row.before), parseSourceText(t, row.path, row.after))
    if got := row.before[old.start:old.end]; got != row.old {
      t.Errorf("%s: the source leaves %q, want %q", row.name, got, row.old)
    }
    if got := row.after[new.start:new.end]; got != row.new {
      t.Errorf("%s: the formatted text leaves %q, want %q", row.name, got, row.new)
    }
  }
}
