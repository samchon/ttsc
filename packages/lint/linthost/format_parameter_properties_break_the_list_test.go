package linthost

import (
  "strings"
  "testing"
)

// TestFormatParameterPropertiesBreakTheList verifies two small layout rules:
// the parameter list of a constructor that declares properties, and the
// parentheses of `??` inside a conditional.
//
//  1. Write constructors with properties, with plain parameters and with one
//     or no parameter.
//  2. Write conditionals with `??`, with logical operators and with
//     parentheses.
//  3. Run each rule alone and require the changed text, or no finding.
//
// @evidence contracts/testing.md#behavioral-verification The rules decide parsed sources and their edits are applied to the text, so every case compares a whole file.
// @evidence contracts/testing.md#independent-expectations Sources and expectations are authored by hand.
// @evidence contracts/testing.md#distinguishing-cases `override` alone declares a property and a decorator does not. The exact CRLF text rejects a line feed alone.
// @evidence contracts/testing.md#execution-ownership Each case parses one source and runs one rule in this process, without a disk, checker or child process.
func TestFormatParameterPropertiesBreakTheList(t *testing.T) {
  const two = `{"tabWidth":2}`
  assertFormatRuleCases(t, "format/parameter-properties", []formatRuleCase{
    {
      name:    "properties",
      options: two,
      src:     "class A {\n  constructor(private x: Foo, public y: Bar) {}\n}\n",
      want:    "class A {\n  constructor(\n    private x: Foo,\n    public y: Bar\n  ) {}\n}\n",
    },
    {
      name:    "override",
      options: two,
      src:     "class Ctrl extends Base {\n  constructor(override rate: number, kind: string) {}\n}\n",
      want:    "class Ctrl extends Base {\n  constructor(\n    override rate: number,\n    kind: string\n  ) {}\n}\n",
    },
    {
      name:    "crlf",
      options: `{"tabWidth":2,"endOfLine":"crlf"}`,
      src:     "class A {\r\n  constructor(private x: Foo, public y: Bar) {}\r\n}\r\n",
      want:    "class A {\r\n  constructor(\r\n    private x: Foo,\r\n    public y: Bar\r\n  ) {}\r\n}\r\n",
    },
    {
      name:    "four spaces",
      options: `{"tabWidth":4}`,
      src:     "class A {\n    constructor(private x: Foo, public y: Bar) {}\n}\n",
      want:    "class A {\n    constructor(\n        private x: Foo,\n        public y: Bar\n    ) {}\n}\n",
    },
    {
      name:    "tabs",
      options: `{"tabWidth":4,"useTabs":true}`,
      src:     "class A {\n\tconstructor(private x: Foo, public y: Bar) {}\n}\n",
      want:    "class A {\n\tconstructor(\n\t\tprivate x: Foo,\n\t\tpublic y: Bar\n\t) {}\n}\n",
    },
    {
      name: "default options and a trailing comma",
      src:  "class A {\n  constructor(private x: Foo, public y: Bar,) {}\n}\n",
      want: "class A {\n  constructor(\n    private x: Foo,\n    public y: Bar\n  ) {}\n}\n",
    },
    // One missing break is enough, wherever it is missing.
    {
      name: "first parameter behind the parenthesis",
      src:  "class A {\n  constructor(private x: Foo,\n    public y: Bar,\n  ) {}\n}\n",
      want: "class A {\n  constructor(\n    private x: Foo,\n    public y: Bar\n  ) {}\n}\n",
    },
    {
      name: "two parameters on one line",
      src:  "class A {\n  constructor(\n    private x: Foo, public y: Bar\n  ) {}\n}\n",
      want: "class A {\n  constructor(\n    private x: Foo,\n    public y: Bar\n  ) {}\n}\n",
    },
    {
      name: "parenthesis behind the last parameter",
      src:  "class A {\n  constructor(\n    private x: Foo,\n    public y: Bar) {}\n}\n",
      want: "class A {\n  constructor(\n    private x: Foo,\n    public y: Bar\n  ) {}\n}\n",
    },
    {name: "parameter over several lines", src: "class A {\n  constructor(private x: {\n    a: Foo;\n  }, public y: Bar) {}\n}\n"},
    // The text of a parameter moves whole; a comment beside one has no place.
    {
      name: "comment openers inside parameters",
      src:  "class A {\n  constructor(private x = \"https://a/*b\", public y: /* c */ Bar) {}\n}\n",
      want: "class A {\n  constructor(\n    private x = \"https://a/*b\",\n    public y: /* c */ Bar\n  ) {}\n}\n",
    },
    {name: "comment between", options: two, src: "class A {\n  constructor(private x: Foo, /* why */ public y: Bar) {}\n}\n"},
    {name: "comment before the first", options: two, src: "class A {\n  constructor(/* why */ private x: Foo, public y: Bar) {}\n}\n"},
    {name: "comment behind the last", options: two, src: "class A {\n  constructor(private x: Foo, public y: Bar /* why */) {}\n}\n"},
    {name: "constructor behind the class name", options: two, src: "class A { constructor(private x: Foo, public y: Bar) {} }\n"},
    {name: "broken list", options: two, src: "class A {\n  constructor(\n    private x: Foo,\n    public y: Bar,\n  ) {}\n}\n"},
    {name: "decorated plain parameter", options: two, src: "class A {\n  constructor(@Inject() rate: Foo, kind: Bar) {}\n}\n"},
    {name: "plain parameters", options: two, src: "class A {\n  constructor(x: Foo, y: Bar) {}\n}\n"},
    {name: "one property", options: two, src: "class A {\n  constructor(private readonly x: Foo) {}\n}\n"},
    {name: "no parameter", options: two, src: "class A {\n  constructor() {}\n}\n"},
  })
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
