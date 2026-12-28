package linthost

import "testing"

// TestRuleFixesTakeTheFirstLineBreakOfAMixedFile verifies which line break a
// built-in rule writes into a file that has two kinds of them.
//
// Any answer is right in a file with one kind. In a mixed one the rules chose by
// themselves, and two fixes of one file could write different breaks.
//
//  1. Suggest a missing case in files that begin with `\n` and with `\r\n`.
//  2. Move a `break` into its block, and add an export below the one it leaves, in
//     the same two files.
//  3. Require the first break of the file in each new line.
//
// @evidence contracts/testing.md#behavioral-verification Each rule runs through the engine, and its edits are applied to the source and compared whole.
// @evidence contracts/testing.md#independent-expectations Each expected text is authored, and the break it adds is the first one of its source.
// @evidence contracts/testing.md#distinguishing-cases In every source the break next to the edit is the other kind, so that neither the nearest break nor a search for `\r\n` passes.
// @evidence contracts/testing.md#execution-ownership Sources stay in memory. Only the rule on exhaustiveness loads a Program.
func TestRuleFixesTakeTheFirstLineBreakOfAMixedFile(t *testing.T) {
  const (
    title = "Add branches for missing cases."
    added = `case "b": { throw new Error("Not implemented yet"); }`
  )
  for _, row := range []struct{ first, other string }{{"\n", "\r\n"}, {"\r\n", "\n"}} {
    declared := "declare const a: \"a\" | \"b\";" + row.first
    assertSuggestionSnapshot(
      t, switchExhaustivenessCheckRuleName,
      declared+"switch (a) {"+row.other+"\tcase \"a\":"+row.other+"}",
      title,
      declared+"switch (a) {"+row.other+"\tcase \"a\":"+row.first+"\t"+added+row.other+"}",
    )
    assertFixSnapshot(
      t, switchCaseBreakPositionRule,
      "switch (a) {"+row.first+"  case 1: {"+row.other+"    b();"+row.other+"  }"+row.other+"  break;"+row.other+"}",
      "switch (a) {"+row.first+"  case 1: {"+row.other+"    b();"+row.first+"    break;"+row.other+"  }"+row.other+"}",
    )
    assertFixSnapshot(
      t, "unicorn/prefer-export-from",
      "import { a } from 'e';"+row.first+"const b = 1;"+row.other+"export { a, b };"+row.other,
      "const b = 1;"+row.other+"export { b };"+row.first+"export { a } from 'e';"+row.other,
    )
  }
}
