package linthost

import (
  "strings"
  "testing"
)

// TestFormatTernaryNullishParensWrapEachOperand verifies the parentheses that
// the formatter puts around a `??` inside a conditional.
//
// Where the parenthesis opens a statement, the statement above decides. If that
// one ends without a semicolon, the parenthesis would continue it as a call.
//
//  1. Write conditionals with `??` as the condition and as either branch, nested,
//     and beside logical operators and parentheses.
//  2. Write a conditional that opens a statement, below statements that end in
//     each way.
//  3. Require the authored text, or no finding.
//
// @evidence contracts/testing.md#behavioral-verification The rule decides parsed sources and its edits are applied to the text, so every case compares a whole file.
// @evidence contracts/testing.md#independent-expectations Sources and expectations are authored by hand.
// @evidence contracts/testing.md#distinguishing-cases A logical operator gets no parentheses, and an operand that has them gets no second pair. A statement above with and without its semicolon differ in that character alone.
// @evidence contracts/testing.md#execution-ownership Each case parses one source and runs one rule in this process, without a disk, checker or child process.
func TestFormatTernaryNullishParensWrapEachOperand(t *testing.T) {
  assertFormatRuleCases(t, "format/ternary-nullish-parens", []formatRuleCase{
    {name: "nullish", src: "const r = a ?? b ? c ?? d : e ?? f;\n", want: "const r = (a ?? b) ? (c ?? d) : (e ?? f);\n"},
    {name: "operands of several bytes", src: "const r = é ?? \"한\" ? 가 ?? 나 : c;\n", want: "const r = (é ?? \"한\") ? (가 ?? 나) : c;\n"},
    // The edits are applied once, and ttsc gives up after ten passes (#2955).
    {
      name: "twelve nested operands",
      src:  "const r = " + strings.Repeat("c ? a ?? (", 12) + "b" + strings.Repeat(") : e", 12) + ";\n",
      want: "const r = " + strings.Repeat("c ? (a ?? (", 12) + "b" + strings.Repeat(")) : e", 12) + ";\n",
    },
    {name: "logical branch", src: "const r = cond ? a || b : (c ?? d);\n"},
    {name: "logical condition", src: "const r = a && b ? c || d : (e ?? f);\n"},
    // Where the parenthesis opens a statement, a semicolon stands before it.
    {name: "terminated above", src: "a;\nb ?? c ? d : e;\n", want: "a;\n(b ?? c) ? d : e;\n"},
    {name: "open above", src: "a\nb ?? c ? d ?? e : f;\n", want: "a\nb ?? c ? (d ?? e) : f;\n"},
    {name: "open body above", src: "if (a) b; else for (;;) l: c\nb ?? c ? d : e;\n"},
    {name: "open branch above", src: "if (a) b = {}\nb ?? c ? d : e;\n"},
    {name: "block above", src: "if (a) {\n}\nb ?? c ? d : e;\n", want: "if (a) {\n}\n(b ?? c) ? d : e;\n"},
    {name: "first statement", src: "b ?? c ? d : e;\n", want: "(b ?? c) ? d : e;\n"},
    {
      name:    "statements without semicolons",
      options: `{"semi":false}`,
      src:     "a\nb ?? c ? d : e, f\n;b ?? c ? d : e\nif (a) b ?? c ? d : e\nx = b ?? c ? d : e\n",
      want:    "a\n;(b ?? c) ? d : e, f\n;(b ?? c) ? d : e\nif (a) (b ?? c) ? d : e\nx = (b ?? c) ? d : e\n",
    },
    {name: "parenthesized", src: "const r = (a ?? b) ? (c ?? d) : (e ?? f);\n"},
  })
}
