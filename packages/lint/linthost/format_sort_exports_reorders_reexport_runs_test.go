package linthost

import "testing"

// TestFormatSortExportsReordersReexportRuns verifies module grouping and
// named specifier sorting while a re-export run moves.
//
//  1. Parse CRLF re-exports with a standalone divider and attached comments.
//  2. Apply type-first, built-in, third-party and relative grouping.
//  3. Compare the full result and confirm that it needs no further edits.
//
// @evidence contracts/testing.md#behavioral-verification The edits move runtime and type re-exports, sort a named re-export in the same pass and preserve comment ownership and CRLF.
// @evidence contracts/testing.md#independent-expectations The literal output follows the explicit group order and lexical order within relative paths. The blank line follows the type group, and every newline is CRLF.
// @evidence contracts/testing.md#distinguishing-cases The case separates two runs with a detached comment and covers an attached leading comment, a trailing comment, a stationary header and a named list whose statement moves.
// @evidence contracts/testing.md#execution-ownership This Go unit runs the parser, rule engine and edit applier in-process. The rule options are supplied directly and config activation is tested separately.
func TestFormatSortExportsReordersReexportRuns(t *testing.T) {
  source := "// Barrel header.\r\n" +
    "export * from \"./z\"; // z note\r\n" +
    "// package note\r\n" +
    "export { z as Beta, a } from \"pkg\";\r\n" +
    "export type * from \"./types\";\r\n" +
    "export * from \"node:fs\";\r\n" +
    "// Separate exports.\r\n\r\n" +
    "export * from \"./b\";\r\n" +
    "export * from \"./a\";\r\n"
  expected := "// Barrel header.\r\n" +
    "export type * from \"./types\";\r\n\r\n" +
    "export * from \"node:fs\";\r\n" +
    "// package note\r\n" +
    "export { a, z as Beta } from \"pkg\";\r\n" +
    "export * from \"./z\"; // z note\r\n" +
    "// Separate exports.\r\n\r\n" +
    "export * from \"./a\";\r\n" +
    "export * from \"./b\";\r\n"
  const options = "{\"endOfLine\":\"crlf\",\"order\":[\"<TYPES>\",\"\",\"<BUILTIN_MODULES>\",\"<THIRD_PARTY_MODULES>\",\"^[.]\"]}"
  assertFixCRLFConsistentWithOptions(t, "format/sort-exports", source, options, expected)
  assertRuleSkipsSourceWithOptions(t, "format/sort-exports", expected, options)
}
