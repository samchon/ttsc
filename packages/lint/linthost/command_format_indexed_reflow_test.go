package linthost

import (
  "strings"
  "testing"
)

// TestCommandFormatIndexedReflow verifies that adjacent width decisions settle
// when a receiver and its index share the last line of the receiver (#2124).
//
//  1. Start with the flat and doubly broken forms and an exact fit.
//  2. Format a chain of calls longer than the pass limit.
//  3. Require the authored layouts, and the chain's own text without its breaks.
//
// @evidence contracts/testing.md#behavioral-verification The command's formatter runs on both sides of the reported cycle, and a run that does not settle fails.
// @evidence contracts/testing.md#independent-expectations At 76 columns the two three-letter bindings overflow by one. Flattening the receiver leaves the index responsible for the break. The shorter binding fits exactly.
// @evidence contracts/testing.md#distinguishing-cases Both competing layouts must settle with one break group. The adjacent fit must stay flat. A chain longer than the pass limit must break in parallel without losing an index.
// @evidence contracts/testing.md#execution-ownership This Go unit formats text in memory.
func TestCommandFormatIndexedReflow(t *testing.T) {
  format := map[string]any{"printWidth": 76}
  const fit = "const ok = prepareHumanArmSweepEnds(shape)(swept)[swept.from === m ? 0 : 1];\n"
  assertFormatCases(t, format, []formatCase{{
    name: "competing layouts",
    src: `const one = prepareHumanArmSweepEnds(shape)(swept)[swept.from === m ? 0 : 1];
const two = prepareHumanArmSweepEnds(shape)(
  swept,
)[swept.from === m
  ? 0
  : 1];
` + fit,
    want: `const one =
  prepareHumanArmSweepEnds(shape)(swept)[swept.from === m ? 0 : 1];
const two = prepareHumanArmSweepEnds(shape)(swept)[swept.from === m
  ? 0
  : 1];
` + fit,
  }})

  rules, err := parseExternalConfigStore(map[string]any{"format": format}, "/project")
  if err != nil {
    t.Fatal(err)
  }
  formatter := newMemoryFormatter(t, rules, "/project")
  chain := "const x = test(firstArgument)" + strings.Repeat("[test(secondArgument)]", 40) + ";\n"
  text := formatInMemory(t, formatter, "/project/chain.ts", chain).text
  flat := strings.ReplaceAll(text, "(\n    secondArgument,\n  )", "(secondArgument)")
  flat = strings.ReplaceAll(flat, "(\n    firstArgument,\n  )", "(firstArgument)")
  flat = strings.Replace(flat, "=\n  test", "= test", 1)
  if flat != chain || flat == text {
    t.Fatalf("unexpected chain layout: %s", text)
  }
  if again := formatInMemory(t, formatter, "/project/chain.ts", text); again.edits != 0 {
    t.Fatalf("a second format made %d edits", again.edits)
  }
}
