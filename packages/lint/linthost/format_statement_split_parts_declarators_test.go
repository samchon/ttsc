package linthost

import "testing"

// TestFormatStatementSplitPartsDeclarators verifies that the declarators of a
// statement get a line each once one of them has a value, and that whatever
// breaks in them hangs from those lines.
//
// The formatter kept `const a = 1, b = 2;` on one line, and no value on such a
// line could take its layout, because two decisions on one line undo each other
// (samchon/ttsc#3931).
//
//  1. Write declarators on one line, below each other and with comments between
//     them, in statements of every place.
//  2. Write what has to stay: declarators without a value that fit, the head of a
//     `for`, and a layout that is settled.
//  3. Run the rule alone and require the authored text, or no finding.
//  4. Format values that are too long or hold bodies with every rule, twice.
//
// @evidence contracts/testing.md#behavioral-verification The rule decides parsed sources and its edits are applied to the text. The last rows go through the passes of the format command, and a second time changes nothing.
// @evidence contracts/testing.md#independent-expectations The texts are authored from the layout of Prettier, which prints a line break behind each comma when a declarator has a value. The shared corpus compares some of them with Prettier itself.
// @evidence contracts/testing.md#distinguishing-cases One value among names parts them all, one column more or less decides names without a value, and a comment stays beside the declarator that it stood beside.
// @evidence contracts/testing.md#execution-ownership Each case parses one source and formats it in this process, without a disk, checker or child process.
func TestFormatStatementSplitPartsDeclarators(t *testing.T) {
  assertFormatRuleCases(t, "format/statement-split", []formatRuleCase{
    {name: "values", src: "const a = 1, b = 2;\n", want: "const a = 1,\n  b = 2;\n"},
    {name: "one value among names", src: "let a, b = 1, c;\n", want: "let a,\n  b = 1,\n  c;\n"},
    {name: "under tabs and crlf", options: `{"useTabs":true,"endOfLine":"crlf"}`, src: "const a = 1, b = 2;\r\n", want: "const a = 1,\r\n\tb = 2;\r\n"},
    {name: "in a block", src: "function f() {\n  let a = 1, b = 2;\n}\n", want: "function f() {\n  let a = 1,\n    b = 2;\n}\n"},
    {name: "in a callback", src: "run(() => {\n  let a = 1, b = 2;\n});\n", want: "run(() => {\n  let a = 1,\n    b = 2;\n});\n"},
    {name: "behind a statement", src: "a(); const b = 1, c = 2;\n", want: "a();\nconst b = 1,\n  c = 2;\n"},
    {name: "comma in front", src: "const a = 1\n  , b = 2;\n", want: "const a = 1,\n  b = 2;\n"},
    {name: "other column", src: "const a = 1,\nb = 2;\n", want: "const a = 1,\n  b = 2;\n"},
    {name: "comment behind the comma", src: "const a = 1, /* c */ b = 2;\n", want: "const a = 1,\n  /* c */ b = 2;\n"},
    {name: "comment in front of the comma", src: "const a = 1 /* c */, b = 2;\n", want: "const a = 1 /* c */,\n  b = 2;\n"},
    {name: "comment at the end of the line", src: "const a = 1, // c\nb = 2;\n", want: "const a = 1, // c\n  b = 2;\n"},
    {
      name: "lines of a value move with it",
      src:  "const a = 1, b = () => {\n  run();\n};\nconst c = 1, d = `\n  x\n`;\n",
      want: "const a = 1,\n  b = () => {\n    run();\n  };\nconst c = 1,\n  d = `\n  x\n`;\n",
    },
    {name: "names that are too long", options: `{"printWidth":32}`, src: "let alpha: string, bravo: string;\n", want: "let alpha: string,\n  bravo: string;\n"},

    {name: "names that fit", options: `{"printWidth":33}`, src: "let alpha: string, bravo: string;\n"},
    {name: "head of a loop", src: "for (let i = 0, n = 1; i < n; i++) {}\n"},
    {name: "settled", src: "const a = 1,\n  b = 2;\nlet c,\n  d;\n"},
    {name: "comma that begins a line behind a comment", src: "const a = 1 // c\n  , b = 2;\n"},
  })
  assertFormatCases(t, map[string]any{"printWidth": 40}, []formatCase{
    {
      name: "chain in the first value",
      src:  "const ok = firstCondition && secondCondition, no = 1;\n",
      want: "const ok =\n    firstCondition && secondCondition,\n  no = 1;\n",
    },
    {
      name: "chain in the last value",
      src:  "const no = 1, ok = firstCondition && secondCondition;\n",
      want: "const no = 1,\n  ok =\n    firstCondition && secondCondition;\n",
    },
    {
      name: "chain in the last value that fits",
      src:  "const no = 1, k = firstCondition && secondCondition;\n",
      want: "const no = 1,\n  k = firstCondition && secondCondition;\n",
    },
    {
      name: "call in the first value",
      src:  "const a = standalone(\"alpha\", \"bravo\", \"charlie\"), b = 1;\n",
      want: "const a = standalone(\n    \"alpha\",\n    \"bravo\",\n    \"charlie\",\n  ),\n  b = 1;\n",
    },
    {
      name: "function bodies",
      src:  "const a = () => { run(); }, b = () => { stop(); };\n",
      want: "const a = () => {\n    run();\n  },\n  b = () => {\n    stop();\n  };\n",
    },
    {
      name: "class body",
      src:  "const A = class { b() { c(); } }, d = 1;\n",
      want: "const A = class {\n    b() {\n      c();\n    }\n  },\n  d = 1;\n",
    },
    {
      name: "object type over lines",
      src:  "let a: {\n  b: 1;\n}, c: 2;\n",
      want: "let a: {\n    b: 1;\n  },\n  c: 2;\n",
    },
    {
      name: "statement of a callback on one line",
      src:  "run(() => { const a = 1, b = { c: 2 }; go(a, b); });\n",
      want: "run(() => {\n  const a = 1,\n    b = { c: 2 };\n  go(a, b);\n});\n",
    },
  })
}
