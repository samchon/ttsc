package linthost

import "testing"

// TestFormatIndentPlacesStatementsAndMembers verifies the indentation of
// statements, class members and their decorators.
//
// The depth of the enclosing blocks decides the column. A body whose head is
// broken over lines, or that is a call argument, belongs to the layout rules.
//
//  1. Write statements and members at a wrong column in each kind of block.
//  2. Add bodies the rule cedes and bodies that already stand right.
//  3. Run the rule alone and require the indented text, or no finding.
//
// @evidence contracts/testing.md#behavioral-verification The rule decides parsed sources and its edits are applied to the text, so every case compares a whole file.
// @evidence contracts/testing.md#independent-expectations Sources and expectations are authored by hand.
// @evidence contracts/testing.md#distinguishing-cases Too much and too little indentation both occur, with tabs and another width. An arrow body stands under a head on one line and under a broken one, and the helper rejects a second edit for a decorator that shares its member's line.
// @evidence contracts/testing.md#execution-ownership Each case parses one source and runs one rule in this process, without a disk, checker or child process.
func TestFormatIndentPlacesStatementsAndMembers(t *testing.T) {
  const two = `{"tabWidth":2}`
  assertFormatRuleCases(t, "format/indent", []formatRuleCase{
    {name: "top level", src: "  const a = 1;\n", want: "const a = 1;\n"},
    {name: "block", src: "function f() {\n      const x = 1;\n}\n", want: "function f() {\n  const x = 1;\n}\n"},
    {name: "width of four", options: `{"tabWidth":4}`, src: "function f() {\nreturn 1;\n}\n", want: "function f() {\n    return 1;\n}\n"},
    {name: "tabs", options: `{"useTabs":true}`, src: "function f() {\nreturn 1;\n}\n", want: "function f() {\n\treturn 1;\n}\n"},
    {name: "case", src: "switch (x) {\n  case 1:\nbreak;\n}\n", want: "switch (x) {\n  case 1:\n    break;\n}\n"},
    {
      name:    "block of a case",
      options: two,
      src:     "switch (s) {\n  case A: {\n        doThing()\n  }\n}\n",
      want:    "switch (s) {\n  case A: {\n    doThing()\n  }\n}\n",
    },
    {name: "switch without a clause", src: "switch (x) {}\n", want: "switch (x) {\n}\n"},
    {name: "switch without a clause in a callback", src: "run(() => {\n  switch (x) {}\n});\n"},
    {
      name: "statements on one line",
      src:  "function f() {\n      const a = 1; const b = 2;\n}\n",
      want: "function f() {\n  const a = 1; const b = 2;\n}\n",
    },
    {name: "arrow body", options: two, src: "const f = () => {\nconst x = 1\n}\n", want: "const f = () => {\n  const x = 1\n}\n"},
    {name: "method body", src: "class C {\n  m() {\nreturn 1;\n  }\n}\n", want: "class C {\n  m() {\n    return 1;\n  }\n}\n"},
    {name: "member", src: "class User {\nname: string = \"\";\n}\n", want: "class User {\n  name: string = \"\";\n}\n"},
    {
      name: "decorated member",
      src:  "class User {\n@Column()\nname: string = \"\";\n}\n",
      want: "class User {\n  @Column()\n  name: string = \"\";\n}\n",
    },
    {
      name: "member with two decorators",
      src:  "class User {\n@Index()\n@Column({ nullable: true })\nemail?: string;\n}\n",
      want: "class User {\n  @Index()\n  @Column({ nullable: true })\n  email?: string;\n}\n",
    },
    {
      name: "decorator on the line of its member",
      src:  "class User {\n@Column() name: string = \"\";\n}\n",
      want: "class User {\n  @Column() name: string = \"\";\n}\n",
    },

    // A comment on the line of a member, a label or a statement belongs to it.
    {
      name: "comments at a wrong column",
      src:  "function f() {\n/* a */ /* b */ g();\n}\nclass C {\n/** c */ @d() e = 1;\n}\nswitch (x) {\n/* h */ case 1:\n}\n",
      want: "function f() {\n  /* a */ /* b */ g();\n}\nclass C {\n  /** c */ @d() e = 1;\n}\nswitch (x) {\n  /* h */ case 1:\n}\n",
    },
    {
      name: "comments behind other content",
      src:  "interface A { /* a */ b: 1; /* c\nd */ e: 1; // f\n  g: 1;\n}\n",
      want: "interface A {\n  /* a */ b: 1;\n  /* c\nd */ e: 1; // f\n  g: 1;\n}\n",
    },
    {
      name: "settled comments",
      src: "interface A {\n  /** a */ b: 1;\n  /**\n   * c\n   */ d: 1;\n  // e\n  f: 1; /* g */\n  h: 1;\n}\nswitch (x) {\n  /* i */ case 1:\n}\n" +
        "function j() {\n  k(); /* l */ m();\n}\n",
    },

    {
      name:    "ceded body under a broken head",
      options: two,
      src: "export const createHook =\n  <T extends Function = () => any>(lifecycle: LifecycleHooks) =>\n  (\n    hook: T,\n  ): void => {\n" +
        "    if (\n      a ||\n      b\n    ) {\n      injectHook(c)\n    }\n  }\n",
    },
    {name: "ceded callback body", options: two, src: "register(() => {\n      doThing()\n})\n"},
    {name: "settled statements on one line", src: "function f() {\n  const a = 1; const b = 2;\n}\n"},
    {name: "settled class", src: "class C {\n  m() {\n    return 1;\n  }\n}\n"},
    {name: "settled blocks", src: "function f() {\n  if (x) {\n    return 1;\n  }\n}\n"},
    {name: "settled decorated member", src: "class User {\n  @Column()\n  name: string = \"\";\n}\n"},
  })
}
