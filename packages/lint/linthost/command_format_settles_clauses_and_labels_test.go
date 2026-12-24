package linthost

import "testing"

// TestCommandFormatSettlesClausesAndLabels verifies the final layout when one
// rule joins a body to its header while others move the same lines.
//
// Joining a body that spans lines carries its other lines along. The shift is
// measured from the header's line, skips empty lines and leaves the inside of
// strings, templates and plain block comments alone.
//
//  1. Write `else if` chains, labels and shared lines in source shapes that
//     take several passes.
//  2. Format each of them, and one more with tabs.
//  3. Require the authored layout.
//
// @evidence contracts/testing.md#behavioral-verification The engine and passes of the format command decide every whole text.
// @evidence contracts/testing.md#independent-expectations Sources and expectations are authored by hand; none is derived from the formatter. No installed Prettier takes part.
// @evidence contracts/testing.md#distinguishing-cases A comment led by stars moves while a plain one keeps its columns, and lines of code move beside literal lines that must not.
// @evidence contracts/testing.md#execution-ownership Every source is parsed and formatted in memory.
func TestCommandFormatSettlesClausesAndLabels(t *testing.T) {
  assertFormatCases(t, map[string]any{}, []formatCase{
    // Chains.
    {
      name: "else_if_chain",
      src:  "if (a)\n  x();\nelse\n  if (b)\n    y();\n",
      want: "if (a) x();\nelse if (b) y();\n",
    },
    {
      name: "else_if_chain_in_a_function",
      src:  "function f() {\n  if (a)\n    x();\n  else\n    if (b)\n      y();\n}\n",
      want: "function f() {\n  if (a) x();\n  else if (b) y();\n}\n",
    },
    {
      name: "else_if_chain_with_a_last_else",
      src:  "if (a)\n  x();\nelse\n  if (b)\n    y();\n  else\n    z();\n",
      want: "if (a) x();\nelse if (b) y();\nelse z();\n",
    },
    // Every level needs the one outside it joined first. Ten levels must fit
    // into the pass limit.
    {
      name: "deep_staircase",
      src: `if (a)
  x1();
else
  if (b)
    x2();
  else
    if (c)
      x3();
    else
      if (d)
        x4();
      else
        if (e)
          x5();
        else
          if (f)
            x6();
          else
            if (g)
              x7();
            else
              if (h)
                x8();
              else
                if (i)
                  x9();
                else
                  x10();
`,
      want: `if (a) x1();
else if (b) x2();
else if (c) x3();
else if (d) x4();
else if (e) x5();
else if (f) x6();
else if (g) x7();
else if (h) x8();
else if (i) x9();
else x10();
`,
    },
    // The brace in front of "else" does not count into the shift.
    {
      name: "header_behind_a_brace",
      src:  "if (a) {\n  x();\n} else\n  if (b)\n    outer: for (const x of xs) {\n      visit(x);\n    }\n",
      want: "if (a) {\n  x();\n} else if (b)\n  outer: for (const x of xs) {\n    visit(x);\n  }\n",
    },

    // Lines a joined body carries along, and lines it does not.
    {
      name: "blank_line_in_a_body",
      src:  "outer:\n  for (const x of xs) {\n    a();\n\n    b();\n  }\n",
      want: "outer: for (const x of xs) {\n  a();\n\n  b();\n}\n",
    },
    {
      name: "comment_led_by_stars_moves",
      src:  "outer:\n  for (const x of xs) {\n    /**\n     * a\n     */\n    visit(x);\n  }\n",
      want: "outer: for (const x of xs) {\n  /**\n   * a\n   */\n  visit(x);\n}\n",
    },
    {
      name: "plain_comment_keeps_its_columns",
      src:  "outer:\n  for (const x of xs) {\n    /* a\n       b */\n    visit(x);\n  }\n",
      want: "outer: for (const x of xs) {\n  /* a\n       b */\n  visit(x);\n}\n",
    },
    {
      name: "string_continuation_keeps_its_columns",
      src:  "outer:\n  run(\"a\\\n   b\");\n",
      want: "outer: run(\"a\\\n   b\");\n",
    },
    {
      name: "template_type_keeps_its_columns",
      src:  "outer:\n  {\n    const v: `a${string}\n     b` = z;\n  }\n",
      want: "outer: {\n  const v: `a${string}\n     b` = z;\n}\n",
    },

    // A keyword takes the column of its statement, also behind a label or once
    // the statement has a line of its own.
    {
      name: "keyword_behind_a_label",
      src:  "function f() {\n  outer: if (a) x(); else y();\n}\n",
      want: "function f() {\n  outer: if (a) x();\n  else y();\n}\n",
    },
    {
      name: "keyword_on_a_shared_line",
      src:  "function f() {\n  foo(); if (a) x(); else y();\n}\n",
      want: "function f() {\n  foo();\n  if (a) x();\n  else y();\n}\n",
    },
  })

  // The body is too long to join, and its new indentation is one tab.
  assertFormatCases(t, map[string]any{"useTabs": true}, []formatCase{{
    name: "tab_indented_body",
    src:  "if (a)\n\tx();\nelse\n\tif (b)\n\t\taVeryLongFunctionNameThatGoesOnAndOn(argumentOne, argumentTwo, three);\n",
    want: "if (a) x();\nelse if (b)\n\taVeryLongFunctionNameThatGoesOnAndOn(argumentOne, argumentTwo, three);\n",
  }})
}
