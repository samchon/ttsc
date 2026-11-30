package linthost

import "testing"

// TestFormatSortExportsOrdersNamedSpecifiers verifies that local export lists
// sort by public name while keeping inline type specifiers after values.
//
//  1. Parse export lists with aliases, quoted names, inline types and comments.
//  2. Enable case-sensitive sorting and disable exported-first ordering.
//  3. Compare the full output and verify the result produces no findings.
//
// @evidence contracts/testing.md#behavioral-verification The rule sorts value and type specifiers by exported name and leaves declarations and commented lists where they were.
// @evidence contracts/testing.md#independent-expectations The authored output orders the empty string, uppercase name and lowercase name before the inline type, using the public aliases as keys.
// @evidence contracts/testing.md#distinguishing-cases Quoted names and aliases differ from their local binding names, and uppercase and lowercase names distinguish case handling. A commented list and a disabled declaration partition stay unchanged.
// @evidence contracts/testing.md#execution-ownership This Go unit runs the syntax rule and edit applier in-process with literal source and options.
func TestFormatSortExportsOrdersNamedSpecifiers(t *testing.T) {
  source := "interface Local {}\n" +
    "export type Public = Local;\n" +
    "export { type T as A, apple, z as Zebra, empty as \"\" };\n" +
    "export { /* keep */ y, b };\n"
  expected := "interface Local {}\n" +
    "export type Public = Local;\n" +
    "export { empty as \"\", z as Zebra, apple, type T as A };\n" +
    "export { /* keep */ y, b };\n"
  const options = "{\"caseSensitive\":true,\"exportedFirst\":false}"
  assertFixSnapshotWithOptions(t, "format/sort-exports", source, options, expected)
  assertRuleSkipsSourceWithOptions(t, "format/sort-exports", expected, options)
}
