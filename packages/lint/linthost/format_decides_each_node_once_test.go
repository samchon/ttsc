package linthost

import (
  "strings"
  "testing"
)

// TestFormatDecidesEachNodeOnce verifies that the breaks of patterns and
// signatures cost no more than the source grows.
//
// A node waits until every pattern and signature around it has its layout. When
// each node asked them anew, curried arrow functions took the cube of their depth,
// in every pass and for every keystroke in an editor.
//
//  1. Nest one kind of syntax on a line, or repeat it, and do so twice as often.
//  2. Let print-width check every node of both files over one memo each.
//  3. Require twice the steps, with a twentieth of room.
//
// @evidence contracts/testing.md#behavioral-verification The registered rule runs over parsed files, and the nodes it looked at to decide their breaks are counted.
// @evidence contracts/testing.md#independent-expectations The bound follows from the size of the input alone.
// @evidence contracts/testing.md#distinguishing-cases Deep and wide sources reach the waiting, the signatures, the patterns and the values by different questions, and two sizes separate linear from faster growth without a clock.
// @evidence contracts/testing.md#execution-ownership Virtual files and direct rule calls need no Program, checker or process.
func TestFormatDecidesEachNodeOnce(t *testing.T) {
  runBesideOthers(t)
  for name, source := range map[string]func(times int) string{
    "curried arrows": func(times int) string {
      return "const f = " + strings.Repeat("(first: A, second: B) => ", times) + "c;\n"
    },
    "nested function types": func(times int) string {
      return "type F = " + strings.Repeat("(a: ", times) + "b" + strings.Repeat(") => void", times) + ";\n"
    },
    "nested patterns": func(times int) string {
      return "const " + strings.Repeat("{ a: ", times) + "b" + strings.Repeat(" }", times) + " = c;\n"
    },
    "nested patterns of a parameter": func(times int) string {
      return "function f(" + strings.Repeat("[a, ", times) + "b" + strings.Repeat("]", times) + ") {}\n"
    },
    "a wide pattern and value": func(times int) string {
      return "const { " + strings.Repeat("a: b, ", times) + "c } = { " + strings.Repeat("d: [e], ", times) + "};\n"
    },
    "many parameters": func(times int) string {
      return "function f(" + strings.Repeat("{ a: [b] }: C, ", times) + "d: E) {}\n"
    },
    "many declarations": func(times int) string {
      return strings.Repeat("const { a, b: c, d } = (e: F) => g; ", times) + "\n"
    },
  } {
    t.Run(name, func(t *testing.T) {
      const times = 100
      steps := func(times int) int {
        return lineLayoutsOf(checkPrintWidth(t, source(times)), DefaultPrintOptions()).steps
      }
      once, twice := steps(times), steps(2*times)
      if once < times {
        t.Fatalf("%d steps for %d nodes: the rule does not count its work", once, times)
      }
      if twice > 2*once+once/20 {
        t.Fatalf("%d steps, and %d for twice the source", once, twice)
      }
    })
  }
}
