package linthost

import "testing"

// TestStatementCommentsTravelWithTheirStatement verifies which statement each
// comment and each foreign byte between two statements belongs to when a sorter
// moves them.
//
//  1. Write two unsorted imports of types with one comment, blank or marker
//     behind the first, above the second or above both.
//  2. Sort them, and require the whole text or no finding.
//
// @evidence contracts/testing.md#behavioral-verification The sorter decides parsed sources and its edits are applied to the text, so every case compares a whole file.
// @evidence contracts/testing.md#independent-expectations A directive of TypeScript speaks for the line below it wherever it stands, TSDoc gives `@packageDocumentation` to the file, and other comments behind a statement annotate that statement.
// @evidence contracts/testing.md#distinguishing-cases A directive stands beside a plain comment in the same place, in both comment forms. A note of the file stands beside a note of the first import, and a blank beyond ASCII beside a conflict marker.
// @evidence contracts/testing.md#execution-ownership Each case parses one source and runs one rule in this process, without a disk, checker or child process.
func TestStatementCommentsTravelWithTheirStatement(t *testing.T) {
  const (
    z = "import type { Z } from \"z\";"
    a = "import type { A } from \"a\";"
  )
  assertFormatRuleCases(t, "format/sort-imports", []formatRuleCase{
    {name: "line comment behind", src: z + " // note\n" + a + "\n", want: a + "\n" + z + " // note\n"},
    {name: "line directive behind", src: z + " // @ts-ignore\n" + a + "\n", want: "// @ts-ignore\n" + a + "\n" + z + "\n"},
    {name: "block comment behind", src: z + " /* note */\n" + a + "\n", want: a + "\n" + z + " /* note */\n"},
    {name: "block directive behind", src: z + " /* @ts-expect-error */\n" + a + "\n", want: "/* @ts-expect-error */\n" + a + "\n" + z + "\n"},
    {name: "block comment over two lines", src: z + " /* note\n more */ // rest\n" + a + "\n", want: "// rest\n" + a + "\n" + z + " /* note\n more */\n"},
    {name: "comment without an end", src: z + "\n" + a + " /* note", want: a + "\n" + z + " /* note"},

    {name: "note of the file", src: "/** @packageDocumentation */\n" + z + "\n" + a + "\n", want: "/** @packageDocumentation */\n" + a + "\n" + z + "\n"},
    {name: "note of the first import", src: "/** Last letter. */\n" + z + "\n" + a + "\n", want: a + "\n/** Last letter. */\n" + z + "\n"},

    {name: "blank beyond ASCII", src: z + "\n\u00a0\ufeff" + a + "\n", want: a + "\n" + z + "\n"},
    {name: "conflict marker", src: z + "\n<<<<<<< ours\n" + a + "\n"},
  })
}
