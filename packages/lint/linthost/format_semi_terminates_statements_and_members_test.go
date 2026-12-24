package linthost

import "testing"

// TestFormatSemiTerminatesStatementsAndMembers verifies the semicolon of every
// statement and type member under "always", the default.
//
// A statement always ends in one. The members of an interface or object type
// end in one when the type is broken over lines, which its first line decides;
// the last member of a flat type stays bare. A comma between members becomes a
// semicolon.
//
//  1. Write each statement kind, member kind and mapped type shape without its
//     semicolon, also before comments and carriage returns.
//  2. Add the shapes that must stay as they are.
//  3. Run the rule alone and require the terminated text, or no finding.
//
// @evidence contracts/testing.md#behavioral-verification The rule decides parsed sources and its edits are applied to the text, so every case compares a whole file.
// @evidence contracts/testing.md#independent-expectations Sources and expectations are authored by hand from the statement and type member grammar.
// @evidence contracts/testing.md#distinguishing-cases Every terminated shape also stands in a form that must not change: flat beside broken types, accessors with a body beside ambient ones and done beside missing terminators.
// @evidence contracts/testing.md#execution-ownership Each case parses one source and runs one rule in this process, without a disk, checker or child process.
func TestFormatSemiTerminatesStatementsAndMembers(t *testing.T) {
  assertFormatRuleCases(t, "format/semi", []formatRuleCase{
    {
      name: "statement kinds",
      src: "import x from \"x\"\nimport y = require(\"y\")\nexport * from \"z\"\nexport = x\nlet a = 1\ntype Alias = number\n" +
        "class Wrap { field = 1 }\nJSON.stringify(a)\nfunction loop() {\n  do {} while (false)\n  for (;;) { break }\n  for (;;) { continue }\n  return 1\n  throw 1\n}\ndebugger\n",
      want: "import x from \"x\";\nimport y = require(\"y\");\nexport * from \"z\";\nexport = x;\nlet a = 1;\ntype Alias = number;\n" +
        "class Wrap { field = 1; }\nJSON.stringify(a);\nfunction loop() {\n  do {} while (false);\n  for (;;) { break; }\n  for (;;) { continue; }\n  return 1;\n  throw 1;\n}\ndebugger;\n",
    },
    {name: "terminated statements", src: "const value = 1;\nJSON.stringify(value);\n"},
    {
      name: "missing bodies",
      src: "declare function a(): void\ndeclare module \"b\"\nfunction c(d: 1): void\nfunction c() {}\nnamespace E.F {}\n" +
        "abstract class G {\n  constructor(a: 1)\n  constructor() {}\n  abstract h(): void\n  i?(): void // note\n  j() {}\n}\nconst k = {\n  l() {}\n};\n",
      want: "declare function a(): void;\ndeclare module \"b\";\nfunction c(d: 1): void;\nfunction c() {}\nnamespace E.F {}\n" +
        "abstract class G {\n  constructor(a: 1);\n  constructor() {}\n  abstract h(): void;\n  i?(): void; // note\n  j() {}\n}\nconst k = {\n  l() {}\n};\n",
    },
    {name: "global of a declaration file", ext: ".d.ts", src: "export as namespace A\n", want: "export as namespace A;\n"},

    {
      name: "interface members",
      src:  "interface Shape {\n  value: string\n  method(): void\n  [key: string]: string\n  (): void\n  new (): Shape\n  get first(): string\n  set first(next: string)\n}\n",
      want: "interface Shape {\n  value: string;\n  method(): void;\n  [key: string]: string;\n  (): void;\n  new (): Shape;\n  get first(): string;\n  set first(next: string);\n}\n",
    },
    {
      name: "terminated members",
      src: "interface Shape {\n  value: string;\n  method(): void;\n  [key: string]: string;\n  (): void;\n  new (): Shape;\n}\n" +
        "type Alias = {\n  name: string;\n};\nclass Value {\n  [key: string]: string;\n}\n",
    },
    {name: "one line interfaces", src: "interface Alpha { alpha: number }\ninterface Bravo { alpha: number; bravo: string }\n"},
    {name: "member before a comment", src: "interface Shape {\n  value: string // note\n}\n", want: "interface Shape {\n  value: string; // note\n}\n"},
    {name: "member before crlf", src: "interface Shape {\r\n  value: string\r\n}\r\n", want: "interface Shape {\r\n  value: string;\r\n}\r\n"},
    {
      name: "member that ends in a brace",
      src:  "interface Outer {\n  nested: {\n    inner: number;\n  }\n}\n",
      want: "interface Outer {\n  nested: {\n    inner: number;\n  };\n}\n",
    },
    {
      name: "broken and flat type literals",
      src:  "type Broken = {\n  name: string\n};\ntype Inline = { name: string };\n",
      want: "type Broken = {\n  name: string;\n};\ntype Inline = { name: string };\n",
    },
    {
      name: "last member of a type opened flat",
      src:  "type Flat = { flat: number\n};\ntype Split = { alpha: number\n  bravo: string };\ninterface Outer {\n  nested: { inner: number\n  }\n}\n",
      want: "type Flat = { flat: number\n};\ntype Split = { alpha: number;\n  bravo: string };\ninterface Outer {\n  nested: { inner: number\n  };\n}\n",
    },
    {
      name: "comma separators",
      src:  "interface Shape {\n  alpha: number,\n  bravo: string\n}\ntype Flat = { charlie: number, delta: string };\n",
      want: "interface Shape {\n  alpha: number;\n  bravo: string;\n}\ntype Flat = { charlie: number; delta: string };\n",
    },
    {
      name: "class index signature and ambient accessor",
      src:  "class Value {\n  [key: string]: string\n}\ndeclare class Ambient {\n  get first(): string\n}\n",
      want: "class Value {\n  [key: string]: string;\n}\ndeclare class Ambient {\n  get first(): string;\n}\n",
    },
    {
      name: "accessors with a body",
      src: "class Value {\n  get first(): string {\n    return \"first\";\n  }\n}\n" +
        "const holder = {\n  get first(): string {\n    return \"first\";\n  },\n};\n",
    },

    {
      name: "broken mapped types",
      src: "type A = {\n  readonly [K in string]: string\n};\ntype B = {\n  +readonly [K in string]+?: string\n};\n" +
        "type C = {\n  -readonly [K in string]-?: string\n};\ntype D = {\n  [K in string as `p${K}`]?: string\n};\n",
      want: "type A = {\n  readonly [K in string]: string;\n};\ntype B = {\n  +readonly [K in string]+?: string;\n};\n" +
        "type C = {\n  -readonly [K in string]-?: string;\n};\ntype D = {\n  [K in string as `p${K}`]?: string;\n};\n",
    },
    {
      name: "mapped types without a type",
      src:  "type A = {\n  [K in string]\n};\ntype B = {\n  readonly [K in string]?\n};\ntype C = {\n  [K in string as `p${K}`]\n};\n",
      want: "type A = {\n  [K in string];\n};\ntype B = {\n  readonly [K in string]?;\n};\ntype C = {\n  [K in string as `p${K}`];\n};\n",
    },
    {
      name: "mapped types before a comment",
      src:  "type A = {\n  [K in string]: string // note\n};\ntype B = {\n  [K in string]: string /* note */\n};\n",
      want: "type A = {\n  [K in string]: string; // note\n};\ntype B = {\n  [K in string]: string /* note */;\n};\n",
    },
    {
      name: "mapped types before crlf",
      src:  "type Plain = {\r\n  [K in string]: string\r\n};\r\ntype Noted = {\r\n  [K in string]: string /* note */\r\n};\r\n",
      want: "type Plain = {\r\n  [K in string]: string;\r\n};\r\ntype Noted = {\r\n  [K in string]: string /* note */;\r\n};\r\n",
    },
    {
      name: "mapped type broken at its first brace",
      src:  "type Opened = {\n  [K in string]: string };\ntype Closed = { [K in string]: string\n};\n",
      want: "type Opened = {\n  [K in string]: string; };\ntype Closed = { [K in string]: string\n};\n",
    },
    {name: "mapped type with a member, which only the checker refuses", src: "type A = {\n  [K in string]: string\n  a: number\n};\n"},
    {
      name: "flat and terminated mapped types",
      src:  "type Flat = { [K in string]: string };\ntype Wrapped = { [K in string]: string\n};\ntype Done = {\n  [K in string]: string;\n};\n",
    },
  })
}
