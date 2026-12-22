package evidence

import (
  "reflect"
  "strings"
  "testing"
)

/**
 * Verifies no comment above a documentation block changes how the block is read
 * (#2705).
 *
 * The parser reports a block from the end of the previous token. Every reader
 * once took the text from there, so a `//` line above a one-line block hid its
 * tags, and the tags of the comments above counted as those of the block.
 *
 *  1. Give each block a reading of its own.
 *  2. Put every kind of ordinary comment above it.
 *  3. Require the same reading, on the lines the block moved to.
 *
 * @evidence contracts/testing.md#behavioral-verification scanTypeScriptInventory, documentedHosts with documentation and readHostTags, and the evidence/todo rule read one parsed source; their results are compared as one value.
 * @evidence contracts/testing.md#independent-expectations The reading of each block is a literal of its row. An ordinary comment is no documentation in TypeScript, so it cannot change one.
 * @evidence contracts/testing.md#distinguishing-cases A citation, one that a tag ends, a review, a withdrawal, an empty block and a debt stand under a note, a hashbang, a line that U+2028 ends, a block comment and comments that carry each of these tags themselves.
 * @evidence contracts/testing.md#execution-ownership TestDocumentationBlockLeavesOutTheCommentsAboveIt is a Go unit entry that parses text in memory.
 */
func TestDocumentationBlockLeavesOutTheCommentsAboveIt(t *testing.T) {
  type reading struct {
    Cited, Reviewed []string
    Lines           []int
    Hidden          bool
    // Hosted counts the citations and reviews of the host, Todos its debts.
    Content, Empty, Hosted, Todos int
  }
  for _, row := range []struct {
    block string
    want  reading
  }{
    {"/** @evidence docs/rules.md#one The reason. */", reading{Cited: []string{"docs/rules.md#one The reason."}, Lines: []int{1}, Content: 1, Hosted: 1}},
    {"/**\n * @evidence docs/rules.md#one The reason.\n * @param none Another tag.\n */", reading{Cited: []string{"docs/rules.md#one The reason."}, Lines: []int{2}, Content: 1, Hosted: 1}},
    {"/** @evidenceReview docs/rules.md#one #0123456 Read. */", reading{Reviewed: []string{"docs/rules.md#one Read."}, Lines: []int{1}, Content: 1, Hosted: 1}},
    {"/** @internal */", reading{Hidden: true}},
    {"/** */", reading{Empty: 1}},
    {"/** @todo Finish it. */", reading{Content: 1, Todos: 1}},
  } {
    for _, above := range []string{
      "",
      "// A note.\n",
      "#!/usr/bin/env node\n",
      "#!/bin/*\n",
      "// A note.\u2028",
      "/* A note. */ /**/ ",
      "/* @evidence docs/rules.md#two Plain. */\n",
      "/*\n * @evidenceReview docs/rules.md#two #0123456 Plain.\n */\n",
      "/// @internal\n",
      "/* @internal */\n",
      "/* @todo Plain. */\n// @todo Plain.\n",
    } {
      source := above + row.block + "\nexport const value = () => 1;\n"
      file := parseTestSource(t, "/repo/src/value.ts", source)
      inventory := scanTypeScriptInventory("src/value.ts", file)
      if len(inventory.Units) != 1 {
        t.Fatalf("%q has %d units", source, len(inventory.Units))
      }
      got := reading{Hidden: inventory.Units[0].Hidden != "", Todos: len(runTodoRule(t, "/repo/src/value.ts", source))}
      moved := strings.Count(above, "\n")
      for _, declaration := range inventory.Declarations {
        got.Cited = append(got.Cited, declaration.Target+" "+declaration.Reason)
        got.Lines = append(got.Lines, declaration.Line-moved)
      }
      for _, review := range inventory.Reviews {
        got.Reviewed = append(got.Reviewed, review.Target+" "+review.Description)
        got.Lines = append(got.Lines, review.Line-moved)
      }
      for _, host := range documentedHosts(file) {
        blocks := host.documentation(file)
        got.Content, got.Empty = len(blocks.Content), len(blocks.Empty)
        cited, reviewed := readHostTags(file, host)
        got.Hosted = len(cited.order) + len(reviewed.order)
      }
      if !reflect.DeepEqual(got, row.want) {
        t.Errorf("%q is read as %+v, want %+v", source, got, row.want)
      }
    }
  }
}
