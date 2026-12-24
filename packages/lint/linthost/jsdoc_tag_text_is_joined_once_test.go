package linthost

import (
  "strings"
  "testing"
)

// TestJSDocTagTextIsJoinedOnce verifies a tag of many lines gets its whole text
// without a copy per line.
//
// Each line was once appended to the text so far, so the bytes copied for one
// long `@example` grew with the square of its lines (#2956).
//
//  1. Parse a comment with a tag of 2000 lines between two short ones.
//  2. Require the text of every tag, without the space around it.
//  3. Require far fewer allocations than lines.
//
// @evidence contracts/testing.md#behavioral-verification The product's parser reads one authored comment, and both the texts and the allocations of that call are observed.
// @evidence contracts/testing.md#independent-expectations The authored lines state the texts, and the bound of 100 allocations stands far from both the growth of one list and one copy per line.
// @evidence contracts/testing.md#distinguishing-cases A copy per line makes at least 2000 allocations, and a list that is not emptied between tags would give the last tag the lines of the one before.
// @evidence contracts/testing.md#execution-ownership The parser reads a string in the lint Go process, without a file, Program or checker.
func TestJSDocTagTextIsJoinedOnce(t *testing.T) {
  const count = 2000
  source := "/**\n * @param\n *   a\n * @example\n" + strings.Repeat(" *   call();\n", count) + " * @returns b \u00a0\n *\n * c\n */"
  block := jsdocBlock{end: len(source), bodyStart: 3, bodyEnd: len(source) - 2}
  var parsed parsedJSDocBlock
  allocated := testing.AllocsPerRun(5, func() { parsed = parseJSDocBlock(source, block) })
  want := []string{"a", strings.TrimSuffix(strings.Repeat("call();\n", count), "\n"), "b\nc"}
  if len(parsed.tags) != len(want) {
    t.Fatalf("found %d tags, want %d", len(parsed.tags), len(want))
  }
  for i, tag := range parsed.tags {
    if tag.content != want[i] {
      t.Errorf("@%s has a text of %d bytes, want %d", tag.lowerName, len(tag.content), len(want[i]))
    }
  }
  if allocated > 100 {
    t.Errorf("%d lines took %.0f allocations, want at most 100", count, allocated)
  }
}
