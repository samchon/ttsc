package linthost

import "testing"

// TestFormatBraceContinuationPlacesEveryKeyword verifies where `else`, `catch`,
// `finally` and the `while` of a do loop stand.
//
// The keyword follows the brace of a block on the same line. Behind a body
// without braces it starts its own line, at the column of its statement.
//
//  1. Write each keyword behind a block and behind a plain statement, in the
//     other place or at a wrong column.
//  2. Run the rule alone.
//  3. Require the keyword moved, or no finding where the rule must not act.
//
// @evidence contracts/testing.md#behavioral-verification The rule decides parsed sources and its edits are applied to the text, so every case compares a whole file.
// @evidence contracts/testing.md#independent-expectations Sources and expectations are authored by hand.
// @evidence contracts/testing.md#distinguishing-cases Both directions occur, and the closing brace of a switch is not that of a block. The exact CRLF text rejects a line feed alone.
// @evidence contracts/testing.md#execution-ownership Each case parses one source and runs one rule in this process, without a disk, checker or child process.
func TestFormatBraceContinuationPlacesEveryKeyword(t *testing.T) {
  const tab = `{"tabWidth":2}`
  assertFormatRuleCases(t, "format/brace-continuation", []formatRuleCase{
    // Behind a block.
    {
      name:    "else",
      options: tab,
      src:     "if (a) {\n  x();\n}\nelse {\n  y();\n}\n",
      want:    "if (a) {\n  x();\n} else {\n  y();\n}\n",
    },
    {
      name:    "else without a space",
      options: tab,
      src:     "if (a) {\n  x();\n}else {\n  y();\n}\n",
      want:    "if (a) {\n  x();\n} else {\n  y();\n}\n",
    },
    {name: "else behind another space", options: tab, src: "if (a) {\n}\u00a0else {\n}\n", want: "if (a) {\n} else {\n}\n"},
    {
      name:    "catch and finally",
      options: tab,
      src:     "try {\n  x();\n}\ncatch (error) {\n  y();\n}\nfinally {\n  z();\n}\n",
      want:    "try {\n  x();\n} catch (error) {\n  y();\n} finally {\n  z();\n}\n",
    },
    {
      name:    "finally without a catch",
      options: tab,
      src:     "try {\n  x();\n}\nfinally {\n  z();\n}\n",
      want:    "try {\n  x();\n} finally {\n  z();\n}\n",
    },
    {name: "while", options: tab, src: "do {\n  tick();\n}\nwhile (ready);\n", want: "do {\n  tick();\n} while (ready);\n"},

    // Behind a plain statement.
    {name: "else behind a statement", options: tab, src: "if (a) x(); else y();\n", want: "if (a) x();\nelse y();\n"},
    {
      name:    "else in a function",
      options: tab,
      src:     "function f() {\n  if (a) x(); else y();\n}\n",
      want:    "function f() {\n  if (a) x();\n  else y();\n}\n",
    },
    {name: "else at a wrong column", options: tab, src: "if (a) x();\n   else y();\n", want: "if (a) x();\nelse y();\n"},
    {name: "else behind a switch", options: tab, src: "if (a) switch (b) {\n} else y();\n", want: "if (a) switch (b) {\n}\nelse y();\n"},
    {name: "while behind a statement", options: tab, src: "do tick(); while (ready);\n", want: "do tick();\nwhile (ready);\n"},
    // What belongs to the statement stands before it on its line.
    {
      name:    "else of a chain",
      options: tab,
      src:     "function f() {\n  if (a) x();\n  else if (b) y(); else z();\n}\n",
      want:    "function f() {\n  if (a) x();\n  else if (b) y();\n  else z();\n}\n",
    },
    {
      name:    "else of a chain behind a block",
      options: tab,
      src:     "if (a) {\n} else if (b) y(); else if (c) z(); else w();\n",
      want:    "if (a) {\n} else if (b) y();\nelse if (c) z();\nelse w();\n",
    },
    {name: "labels", options: tab, src: "  a: 나: if (b) x(); else y();\n", want: "  a: 나: if (b) x();\n  else y();\n"},
    {name: "leading comment", options: tab, src: "  /* c */ if (a) x(); else y();\n", want: "  /* c */ if (a) x();\n  else y();\n"},
    {name: "crlf", options: `{"endOfLine":"crlf"}`, src: "if (a) x(); else y();\r\n", want: "if (a) x();\r\nelse y();\r\n"},

    // Nothing to do, or not yet: the column is unknown until the statement has
    // its own line.
    {name: "canonical block", options: tab, src: "if (a) {\n  x();\n} else {\n  y();\n}\n"},
    {name: "canonical statement", options: tab, src: "if (a) x();\nelse y();\n"},
    {name: "no else", options: tab, src: "if (a) {\n  x();\n}\nrun();\n"},
    {name: "line comment", options: tab, src: "if (a) {\n  x();\n}\n// note\nelse {\n  y();\n}\n"},
    {name: "block comment", options: tab, src: "if (a) {\n  x();\n} /* note */ else {\n  y();\n}\n"},
    {name: "shared line", options: tab, src: "function f() {\n  foo(); if (a) x(); else y();\n}\n"},
    {name: "shared line behind a comment", options: tab, src: "foo(); /* c */ if (a) x(); else y();\n"},
    {name: "body of another branch", options: tab, src: "if (a) do x(); while (b);\n"},
  })
}
