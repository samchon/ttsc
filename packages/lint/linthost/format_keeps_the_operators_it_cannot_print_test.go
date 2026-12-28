package linthost

import "testing"

// TestFormatKeepsTheOperatorsItCannotPrint verifies where a long run of operators
// does not get the layout of Prettier, because that layout would lose a comment,
// needs parentheses around JSX or would join lines an author broke.
//
//  1. Write a comment between operands, behind `=` and behind `return`.
//  2. Write an operand of JSX, declarations that share a line and chains that
//     already stand on several lines.
//  3. Require a break behind an operator alone, or the source unchanged, from the
//     first format and from a second one.
//
// @evidence contracts/testing.md#behavioral-verification The engine and passes of the format command decide every whole text.
// @evidence contracts/testing.md#independent-expectations Every expectation is authored by hand from the limits that the format guide states.
// @evidence contracts/testing.md#distinguishing-cases The corpus of TestFormatPrettierConformance holds the same operands without a comment, JSX or a neighbor, and there the value moves or takes parentheses.
// @evidence contracts/testing.md#execution-ownership Every source is parsed and formatted in memory.
func TestFormatKeepsTheOperatorsItCannotPrint(t *testing.T) {
  assertFormatCases(t, map[string]any{"printWidth": 40}, []formatCase{
    {
      name: "comment between operands",
      src:  "const ok = firstCondition /* why */ && secondCondition;\n",
      want: "const ok = firstCondition /* why */ &&\n  secondCondition;\n",
    },
    {
      name: "comment behind the equals sign",
      src:  "const ok = /* why */ firstCondition && secondCondition;\n",
      want: "const ok = /* why */ firstCondition &&\n  secondCondition;\n",
    },
    {
      name: "comment behind return",
      src:  "function f() {\n  return /* why */ firstCondition && secondCondition;\n}\n",
      want: "function f() {\n  return /* why */ firstCondition &&\n    secondCondition;\n}\n",
    },
    {
      name: "operand of jsx",
      ext:  ".tsx",
      src:  "const view = firstCondition && <b>secondCondition</b>;\n",
      want: "const view = firstCondition &&\n  <b>secondCondition</b>;\n",
    },
    {
      name: "declarations on one line",
      src:  "const ok = firstCondition && secondCondition, no = 1;\n",
      want: "const ok = firstCondition &&\n  secondCondition, no = 1;\n",
    },
    {name: "lines of an author", src: "const ok = first &&\n  second;\nconst no =\n  first || second;\n"},
    {name: "operators in a template", src: "const text = `/${firstAmount + secondAmount}/${third}`;\n"},
  })
}
