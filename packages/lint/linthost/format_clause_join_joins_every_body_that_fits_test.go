package linthost

import "testing"

// TestFormatClauseJoinJoinsEveryBodyThatFits verifies which bodies without
// braces the rule pulls onto the line of their header.
//
// A body joins when it fits the width, no comment stands between the two and it
// is not an empty statement. A block below its header stays, except behind a
// label and as the only statement of a `case`.
//
//  1. Write each header kind above a body that fits, does not fit, is empty,
//     is commented or has braces.
//  2. Run the rule alone.
//  3. Require the joined text, or no finding.
//
// @evidence contracts/testing.md#behavioral-verification The rule decides parsed sources and its edits are applied to the text, so every case compares a whole file.
// @evidence contracts/testing.md#independent-expectations Sources and expectations are authored by hand.
// @evidence contracts/testing.md#distinguishing-cases One source joins at width 22 and not at 21, and each header kind stands with both a body to join and one to leave.
// @evidence contracts/testing.md#execution-ownership Each case parses one source and runs one rule in this process, without a disk, checker or child process.
func TestFormatClauseJoinJoinsEveryBodyThatFits(t *testing.T) {
  const wide = `{"printWidth":80,"tabWidth":2}`
  const long = "if (cond)\n  thisIsAVeryLongFunctionCallThatWouldExceedTheEightyColumnPrintWidthBudget();\n"
  const atLimit = "if (ready) run();\nelse\n  stopEverything();\n"
  assertFormatRuleCases(t, "format/clause-join", []formatRuleCase{
    {name: "if", options: wide, src: "if (a)\n  b();\n", want: "if (a) b();\n"},
    {
      name:    "else",
      options: wide,
      src:     "if (ready)\n  run();\nelse\n  stop();\n",
      want:    "if (ready) run();\nelse stop();\n",
    },
    {name: "do", options: wide, src: "do\n  tick();\nwhile (ready);\n", want: "do tick();\nwhile (ready);\n"},
    {
      name:    "loops",
      options: wide,
      src:     "for (let i = 0; i < n; i++)\n  go(i);\nwhile (x)\n  tick();\nfor (const key in object)\n  visit(key);\nfor (const item of items)\n  visit(item);\n",
      want:    "for (let i = 0; i < n; i++) go(i);\nwhile (x) tick();\nfor (const key in object) visit(key);\nfor (const item of items) visit(item);\n",
    },
    {name: "with", options: wide, src: "with (scope)\n  run();\n", want: "with (scope) run();\n"},
    {
      name:    "label of a loop",
      options: wide,
      src:     "outer:\nfor (const item of items) {\n  break outer;\n}\n",
      want:    "outer: for (const item of items) {\n  break outer;\n}\n",
    },
    {name: "label of a block", options: wide, src: "outer:\n{\n  run();\n}\n", want: "outer: {\n  run();\n}\n"},
    {
      name:    "block of a case",
      options: wide,
      src:     "switch (x) {\n  case 1:\n    {\n      run();\n    }\n  default:\n  {}\n}\n",
      want:    "switch (x) {\n  case 1: {\n    run();\n  }\n  default: {}\n}\n",
    },
    {
      name:    "label of an indented loop",
      options: wide,
      src:     "outer:\n  for (const item of items) {\n    visit(item);\n  }\n",
      want:    "outer: for (const item of items) {\n  visit(item);\n}\n",
    },
    {name: "template over two lines", options: wide, src: "outer:\n  run(`a\nb`);\n", want: "outer: run(`a\nb`);\n"},
    {
      name:    "attribute over two lines",
      ext:     ".tsx",
      options: wide,
      src:     "outer:\n    run(<p title=\"a\n      b\" />);\n",
      want:    "outer: run(<p title=\"a\n      b\" />);\n",
    },
    {
      name:    "else above an open if",
      options: wide,
      src:     "if (a) b();\nelse\n  if (c) {\n    d();\n  }\n",
      want:    "if (a) b();\nelse if (c) {\n  d();\n}\n",
    },
    {
      name:    "label under tabs",
      options: `{"printWidth":80,"tabWidth":4,"useTabs":true}`,
      src:     "outer:\n\tfor (const item of items) {\n\t\tvisit(item,\n\t\t  other);\n\t}\n",
      want:    "outer: for (const item of items) {\n\tvisit(item,\n\t  other);\n}\n",
    },
    {
      name:    "label above a line without room to move",
      options: wide,
      src:     "outer:\n    for (const item of items) {\nvisit(item);\n    }\n",
      want:    "outer: for (const item of items) {\nvisit(item);\n}\n",
    },
    {name: "header over lines", options: wide, src: "if (\n  a\n)\n  b();\n"},
    {name: "body over lines", options: wide, src: "if (a)\n  run(\n    b,\n  );\n"},

    {name: "else at the width", options: `{"printWidth":22,"tabWidth":2}`, src: atLimit, want: "if (ready) run();\nelse stopEverything();\n"},
    {name: "else past the width", options: `{"printWidth":21,"tabWidth":2}`, src: atLimit},
    {name: "long body", options: wide, src: long},
    {
      name:    "long body in a wide file",
      options: `{"printWidth":120,"tabWidth":2}`,
      src:     long,
      want:    "if (cond) thisIsAVeryLongFunctionCallThatWouldExceedTheEightyColumnPrintWidthBudget();\n",
    },

    {name: "block and a statement of a case", options: wide, src: "switch (x) {\n  case 1:\n    {\n      run();\n    }\n    break;\n}\n"},
    {name: "joined body", options: wide, src: "if (a) b();\n"},
    {name: "block", options: wide, src: "if (a) {\n  b();\n}\n"},
    {name: "block below if", options: wide, src: "if (a)\n{ b(); }\n"},
    {name: "block below else", options: wide, src: "if (ready) run();\nelse\n{ stop(); }\n"},
    {name: "open block below else", options: wide, src: "if (ready) run();\nelse\n{\n  stop();\n}\n"},
    {name: "block below do", options: wide, src: "do\n{ tick(); } while (ready);\n"},
    {name: "open block below do", options: wide, src: "do\n{\n  tick();\n} while (ready);\n"},
    {name: "line comment", options: wide, src: "if (ready) run();\nelse\n  // note\n  stop();\n"},
    {name: "block comment", options: wide, src: "if (ready) run();\nelse\n  /* note */\n  stop();\n"},
    {name: "empty else", options: wide, src: "if (ready) run();\nelse\n  ;\n"},
    {name: "empty do", options: wide, src: "do\n  ;\nwhile (ready);\n"},
    {name: "empty while", options: wide, src: "while (x)\n  ;\n"},
    {name: "empty for", options: wide, src: "for (let i = 0; i < n; i++)\n  ;\n"},
  })
}
