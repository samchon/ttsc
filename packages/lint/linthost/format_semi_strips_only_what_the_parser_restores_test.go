package linthost

import "testing"

// TestFormatSemiStripsOnlyWhatTheParserRestores verifies which semicolons go
// under "never".
//
// A semicolon may go when the parser inserts it again: before a line break, a
// closing brace or the end of the file. It stays when the next token would
// continue the statement, or when both share a line. A comma that must
// separate members becomes a semicolon.
//
//  1. Write statements, class fields and type members before each kind of next
//     token, with comments and carriage returns between.
//  2. Run the rule alone under "never".
//  3. Require exactly the needless semicolons gone, or no finding.
//
// @evidence contracts/testing.md#behavioral-verification The rule decides parsed sources and its edits are applied to the text, so every case compares a whole file.
// @evidence contracts/testing.md#independent-expectations Sources and expectations are authored by hand from ECMAScript's rules of automatic semicolon insertion.
// @evidence contracts/testing.md#distinguishing-cases A bracket, a slash of a regular expression, a computed member and a call signature keep the semicolon before them, while a comment that starts with a slash does not.
// @evidence contracts/testing.md#execution-ownership Each case parses one source and runs one rule in this process, without a disk, checker or child process.
func TestFormatSemiStripsOnlyWhatTheParserRestores(t *testing.T) {
  cases := []formatRuleCase{
    // Statements.
    {name: "type alias", src: "type T = number;\n", want: "type T = number\n"},
    {name: "before crlf", src: "a = 1;\r\nb = 2\r\n", want: "a = 1\r\nb = 2\r\n"},
    {name: "before a closing brace", src: "if (x) { a(); }\n", want: "if (x) { a() }\n"},
    {name: "before a line comment", src: "const a = b;\n// note\nconst c = d;\n", want: "const a = b\n// note\nconst c = d\n"},
    {name: "before a block comment", src: "const a = b;\n/* c */\nconst d = e;\n", want: "const a = b\n/* c */\nconst d = e\n"},
    {name: "before a comment over lines", src: "a = 1; /* note\nnote */ b = 2\n", want: "a = 1 /* note\nnote */ b = 2\n"},
    {name: "before a comment on one line", src: "a = 1; /* note */ b = 2\n"},
    {name: "before a statement on the line", src: "a = 1; b = 2\n"},
    {name: "before else", src: "if (a) b(); else c();\n", want: "if (a) b(); else c()\n"},
    {name: "before while", src: "do f(); while (x);\n", want: "do f(); while (x)\n"},
    {name: "before a bracket", src: "const a = 1;\n[1, 2].forEach((n) => n);\n", want: "const a = 1;\n[1, 2].forEach((n) => n)\n"},
    {name: "before a regular expression", src: "const a = b;\n/re/.test(c);\n", want: "const a = b;\n/re/.test(c)\n"},
    {name: "before a parenthesis", src: "a;\n(b);\n", want: "a;\n(b)\n"},
    {name: "before a template", src: "a;\n`b`;\n", want: "a;\n`b`\n"},
    {name: "before a plus", src: "a;\n+b;\n", want: "a;\n+b\n"},
    {name: "before a minus", src: "a;\n-b;\n", want: "a;\n-b\n"},
    {name: "before jsx", ext: ".tsx", src: "a;\n<b />;\n", want: "a;\n<b />\n"},
    {name: "before a parenthesis behind other spaces", src: "a;\n\u00a0\ufeff(b);\n", want: "a;\n\u00a0\ufeff(b)\n"},
    {name: "behind a line separator", src: "a; // c\u2028(b); // d\u2028c;\n", want: "a; // c\u2028(b) // d\u2028c\n"},
    {
      name: "before from",
      src:  "export { a };\n// c\nfrom(b);\nexport { b };\nfromage(b);\nexport { c } from \"c\";\nfrom(b);\n",
      want: "export { a };\n// c\nfrom(b)\nexport { b }\nfromage(b)\nexport { c } from \"c\"\nfrom(b)\n",
    },
    {name: "names that open a declaration", src: "global;\n{ a; }\nlet;\nb;\ntype;\nc;\nglobal;\n", want: "global;\n{ a }\nlet;\nb\ntype\nc\nglobal\n"},
    {
      name: "missing bodies",
      src: "declare function a(): void;\ndeclare function a(b: 1): void;\n{ a(); }\ndeclare module \"c\";\ndeclare module \"d\";\n{ a(); }\n" +
        "declare class E {\n  constructor();\n  f(): void;\n  [\"g\"](): void;\n  h() {};\n}\n",
      want: "declare function a(): void\ndeclare function a(b: 1): void;\n{ a() }\ndeclare module \"c\"\ndeclare module \"d\";\n{ a() }\n" +
        "declare class E {\n  constructor()\n  f(): void\n  [\"g\"](): void\n  h() {}\n}\n",
    },
    {name: "global of a declaration file", ext: ".d.ts", src: "export as namespace A;\n", want: "export as namespace A\n"},
    {
      name: "object literal accessor",
      src:  "const holder = {\n  get first(): string {\n    return \"first\";\n  },\n};\n",
      want: "const holder = {\n  get first(): string {\n    return \"first\"\n  },\n}\n",
    },

    // Class fields.
    {name: "field before a brace", src: "JSON.stringify(1);\nclass A { x: number = 0; }\n", want: "JSON.stringify(1)\nclass A { x: number = 0 }\n"},
    {name: "fields", src: "class A {\n  a = 1;\n  b = 2;\n}\n", want: "class A {\n  a = 1\n  b = 2\n}\n"},
    {
      name: "field before a computed member",
      src:  "class F {\n  a = 1;\n  [\"x\"]() {}\n  b = 2;\n}\n",
      want: "class F {\n  a = 1;\n  [\"x\"]() {}\n  b = 2\n}\n",
    },
    {name: "field before a generator", src: "class F {\n  a = 1;\n  *b() {}\n}\n"},
    {
      name: "field before a member named like an operator",
      src:  "class F {\n  a = 1;\n  in;\n  b = 1;\n  instanceof;\n  c = 1;\n  input;\n}\n",
      want: "class F {\n  a = 1;\n  in\n  b = 1;\n  instanceof\n  c = 1\n  input\n}\n",
    },
    {
      name: "field before a quoted member named like an operator",
      src:  "class F {\n  a = 1;\n  \"in\"() {}\n  b = 1;\n  'instanceof'() {}\n  c = 1;\n  \"input\"() {}\n}\n",
      want: "class F {\n  a = 1;\n  \"in\"() {}\n  b = 1;\n  'instanceof'() {}\n  c = 1\n  \"input\"() {}\n}\n",
    },
    {
      name: "semicolon behind the body of an accessor",
      src:  "class F {\n  get a() { return 1 };\n  set a(b) {} ;\n  c = 1;\n}\n",
      want: "class F {\n  get a() { return 1 }\n  set a(b) {} \n  c = 1\n}\n",
    },
    {
      name: "field named like a modifier",
      src:  "class F {\n  get;\n  a;\n  set;\n  b;\n  static;\n  c;\n  export;\n  e;\n  default;\n  class;\n  const;\n  enum;\n  get = 1;\n  \"set\";\n  d;\n}\n",
      want: "class F {\n  get;\n  a\n  set;\n  b\n  static;\n  c\n  export;\n  e\n  default;\n  class\n  const;\n  enum\n  get = 1\n  \"set\"\n  d\n}\n",
    },

    // Type members.
    {name: "members", src: "interface A {\n  a: number;\n  b: string;\n}\n", want: "interface A {\n  a: number\n  b: string\n}\n"},
    {name: "bare members", src: "interface A {\n  a: number\n  b: string\n}\n"},
    {name: "member behind a space", src: "interface I {\n  a: number ;\n}\n", want: "interface I {\n  a: number \n}\n"},
    {name: "member before a call signature", src: "interface D {\n  a: number;\n  (): void;\n}\n", want: "interface D {\n  a: number;\n  (): void\n}\n"},
    {name: "member before a generic call signature", src: "interface D {\n  a: number;\n  <T>(): void;\n}\n", want: "interface D {\n  a: number;\n  <T>(): void\n}\n"},
    {
      name: "member named like a modifier",
      src:  "interface D {\n  get;\n  a;\n  \"set\";\n  b;\n  static;\n  c;\n  get: 1;\n  d;\n}\n",
      want: "interface D {\n  get;\n  a\n  \"set\";\n  b\n  static;\n  c\n  get: 1\n  d\n}\n",
    },
    {name: "flat members", src: "type T = { a: number; b: string };\n", want: "type T = { a: number; b: string }\n"},
    {name: "last flat member", src: "type Flat = { alpha: number; };\n", want: "type Flat = { alpha: number }\n"},
    {
      name: "members of a type opened flat",
      src:  "type Flat = { alpha: number;\n  bravo: string };\ntype Broken = {\n  alpha: number;\n  bravo: string;\n};\n",
      want: "type Flat = { alpha: number;\n  bravo: string }\ntype Broken = {\n  alpha: number\n  bravo: string\n}\n",
    },
    {name: "needless commas", src: "interface Shape {\n  alpha: number,\n  bravo: string,\n}\n", want: "interface Shape {\n  alpha: number\n  bravo: string\n}\n"},
    {
      name: "needed commas",
      src:  "type Flat = { alpha: number, bravo: string };\ninterface Call {\n  charlie: number,\n  (): void\n}\n",
      want: "type Flat = { alpha: number; bravo: string }\ninterface Call {\n  charlie: number;\n  (): void\n}\n",
    },
    {
      name: "mapped types",
      src:  "type A = {\n  [K in string]: string;\n};\ntype B = { [K in string]: string; };\n",
      want: "type A = {\n  [K in string]: string\n}\ntype B = { [K in string]: string }\n",
    },
  }
  for i := range cases {
    cases[i].options = `{"prefer":"never"}`
  }
  assertFormatRuleCases(t, "format/semi", cases)
}
