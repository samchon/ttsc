package linthost

import "testing"

// TestFormatStatementSplitGivesEachStatementALine verifies the two rules that
// place whole statements: one splits statements that share a line, the other
// moves a lone guard semicolon onto the statement it guards.
//
//  1. Write statements that share a line, with a comment, an empty statement
//     or a guard among them.
//  2. Write a guard semicolon above statements that need it and that do not.
//  3. Run each rule alone and require the placed text, or no finding.
//
// @evidence contracts/testing.md#behavioral-verification The rules decide parsed sources and their edits are applied to the text, so every case compares a whole file.
// @evidence contracts/testing.md#independent-expectations Sources and expectations are authored by hand.
// @evidence contracts/testing.md#distinguishing-cases A guard joins a parenthesis, a bracket and a template, but not a declaration, a commented statement or the end of the file, and not when semicolons are on.
// @evidence contracts/testing.md#execution-ownership Each case parses one source and runs one rule in this process, without a disk, checker or child process.
func TestFormatStatementSplitGivesEachStatementALine(t *testing.T) {
  assertFormatRuleCases(t, "format/statement-split", []formatRuleCase{
    {name: "two", src: "const a = 1; let b = 2;\n", want: "const a = 1;\nlet b = 2;\n"},
    {name: "three", src: "const a = 1; const b = 2; const c = 3;\n", want: "const a = 1;\nconst b = 2;\nconst c = 3;\n"},
    {name: "crlf", options: `{"endOfLine":"crlf"}`, src: "const a = 1; const b = 2;\r\n", want: "const a = 1;\r\nconst b = 2;\r\n"},
    {
      name: "in a block",
      src:  "function f() {\n  const a = 1; const b = 2;\n}\n",
      want: "function f() {\n  const a = 1;\n  const b = 2;\n}\n",
    },
    {
      name: "in a namespace under tabs", options: `{"useTabs":true}`,
      src:  "namespace N {\n\ta(); b();\n}\n",
      want: "namespace N {\n\ta();\n\tb();\n}\n",
    },
    {
      name: "beside the brace of a function",
      src:  "function f() { a(); b(); }\n",
      want: "function f() {\n  a();\n  b(); }\n",
    },
    {
      name: "beside the label of a case",
      src:  "switch (x) {\n  case 1: f(); break;\n  default: g();\n}\n",
      want: "switch (x) {\n  case 1:\n    f();\n    break;\n  default:\n    g();\n}\n",
    },
    {
      name: "in a broken callback",
      src:  "run(() => {\n  a(); b();\n});\n",
      want: "run(() => {\n  a();\n  b();\n});\n",
    },
    {name: "in a callback on one line", src: "run(() => { a(); b(); });\n"},
    {name: "behind a comment marker in a string", src: "a(\"//\"); b();\n", want: "a(\"//\");\nb();\n"},
    // A callback splits as a whole or not at all; a function splits what it can.
    {name: "comment in a callback", src: "run(() => {\n  a(); b(); /* keep */ c();\n});\n"},
    {
      name: "comment in a function",
      src:  "function f() {\n  a(); b(); /* keep */ c();\n}\n",
      want: "function f() {\n  a();\n  b(); /* keep */ c();\n}\n",
    },
    {name: "block of a default", src: "switch (x) {\n  default: {\n    f();\n  }\n}\n"},
    {name: "one per line", src: "const a = 1;\nconst b = 2;\nconst c = 3;\n"},
    {name: "empty statements", src: "const a = 1;;;\n"},
    {name: "comment between", src: "const a = 1; /*c*/ const b = 2;\n"},
    {name: "block of a case", src: "switch (x) {\n  case 2: {\n    break;\n  }\n}\n"},
    {
      name: "block and a statement of a case",
      src:  "switch (x) {\n  case 2: {\n    f();\n  } g();\n}\n",
      want: "switch (x) {\n  case 2:\n    {\n    f();\n  }\n    g();\n}\n",
    },
    // format/indent leaves the lines of such a body, so the brace stays too.
    {name: "block and a statement of a case in a body without braces", src: "if (a)\n  switch (x) {\n    case 2: {\n      f();\n    }\n      g();\n  }\n"},
    {name: "guard", options: `{"tabWidth":2}`, src: "// guard\n;(bar as Baz).qux()\n"},
  })
  const off = `{"semi":false}`
  assertFormatRuleCases(t, "format/orphan-semi", []formatRuleCase{
    {name: "guard of a parenthesis", options: off, src: "// guard\n;\n(bar as Baz).qux()\n", want: "// guard\n;(bar as Baz).qux()\n"},
    {name: "guard of a bracket", options: off, src: ";\n[1, 2].forEach(visit)\n", want: ";[1, 2].forEach(visit)\n"},
    {name: "guard before another space", options: off, src: ";\n\u00a0(bar as Baz).qux()\n", want: ";(bar as Baz).qux()\n"},
    {name: "guard of a template", options: off, src: ";\n`value`\n", want: ";`value`\n"},
    {
      name: "guards in every statement list", options: off,
      src:  "function f() {\n  ;\n  (a as B).c()\n}\nnamespace N {\n  ;\n  [1].map(g)\n}\nswitch (x) {\n  case 1:\n    ;\n    (a as B).c()\n  default:\n    ;\n    (a as B).c()\n}\n",
      want: "function f() {\n  ;(a as B).c()\n}\nnamespace N {\n  ;[1].map(g)\n}\nswitch (x) {\n  case 1:\n    ;(a as B).c()\n  default:\n    ;(a as B).c()\n}\n",
    },
    {name: "empty bodies", options: off, src: "while (x)\n  ;\n(a as B).c()\nif (x)\n  ;\n(a as B).c()\nouter:\n  ;\n(a as B).c()\n"},
    {name: "semicolon behind a block", options: off, src: "if (x) {};\n(a as B).c()\n"},
    {name: "guard without the option", src: ";\n(a as B).c();\n"},
    {name: "joined guard", options: off, src: ";(bar as Baz).qux()\n"},
    {name: "guard above a block comment", options: off, src: ";\n/* c */\n(bar as Baz).qux();\n"},
    {name: "guard above a line comment", options: off, src: ";\n// c\n(bar as Baz).qux();\n"},
    {name: "guard of a declaration", options: off, src: ";\nconst a = 1;\n"},
    {name: "guard at the end", options: off, src: ";\n"},
    {name: "guard at the end without a break", options: off, src: ";"},
    {name: "guard with semicolons on", options: `{"semi":true}`, src: "foo();\n;\n(bar as Baz).qux();\n"},
  })
}
