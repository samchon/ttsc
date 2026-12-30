package linthost

import "testing"

// TestFormatRulesMeasureATabToItsStop verifies the width at which the rules that
// join or break a line decide, for a line with a space in front of a tab.
//
// A tab reaches the next tab stop, so two spaces and a tab end at column four
// when a stop is four columns wide. Two rules gave every tab four columns of its
// own and found such a line two columns too wide, where format/print-width
// accepted it (samchon/ttsc#3930).
//
//  1. Give each decision the last width that takes the line, and one column less.
//  2. Require the line to be joined or kept at the first, and left or broken at
//     the second.
//  3. Move the body of a label by the distance between two such indentations.
//
// @evidence contracts/testing.md#behavioral-verification Each registered rule runs over a parsed file with its options, and its edits are applied and checked again.
// @evidence contracts/testing.md#independent-expectations The columns are counted by hand on the written lines, with a tab stop every four columns.
// @evidence contracts/testing.md#distinguishing-cases Each decision has the last width that fits and the first that does not. A tab stands in the indentation, and behind code whose column decides its width.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit. TestFormatPrintWidthMeasuresLinesInColumns owns the measure itself.
func TestFormatRulesMeasureATabToItsStop(t *testing.T) {
  assertFormatRuleCases(t, "format/clause-join", []formatRuleCase{
    {
      name:    "joined line that fits",
      options: `{"printWidth":15,"tabWidth":4}`,
      src:     "{\n  \tif (a)\n  \t    b();\n}\n",
      want:    "{\n  \tif (a) b();\n}\n",
    },
    {
      name:    "joined line past the width",
      options: `{"printWidth":14,"tabWidth":4}`,
      src:     "{\n  \tif (a)\n  \t    b();\n}\n",
    },
    {
      name:    "tab inside a joined line that fits",
      options: `{"printWidth":15,"tabWidth":4}`,
      src:     "if (a)\n  b(1,\t2);\n",
      want:    "if (a) b(1,\t2);\n",
    },
    {
      name:    "tab inside a joined line past the width",
      options: `{"printWidth":14,"tabWidth":4}`,
      src:     "if (a)\n  b(1,\t2);\n",
    },
    {
      name:    "inner lines of a labeled body",
      options: `{"tabWidth":4}`,
      src:     "{\n\touter:\n  \t  run(\n        a\n      );\n}\n",
      want:    "{\n\touter: run(\n      a\n    );\n}\n",
    },
  })
  const parents = "namespace N {\n  \tinterface A extends B, C {}\n}\n"
  const defaults = "namespace N {\n  \tinterface A<T = Bbbb> {}\n}\n"
  assertFormatRuleCases(t, "format/declaration-header", []formatRuleCase{
    {name: "header that fits", options: `{"printWidth":31,"tabWidth":4}`, src: parents},
    {
      name:    "header past the width",
      options: `{"printWidth":30,"tabWidth":4}`,
      src:     parents,
      want:    "namespace N {\n  \tinterface A\n  \t    extends B, C {}\n}\n",
    },
    {
      name:    "clause that fits",
      options: `{"printWidth":23,"tabWidth":4}`,
      src:     parents,
      want:    "namespace N {\n  \tinterface A\n  \t    extends B, C {}\n}\n",
    },
    {
      name:    "clause past the width",
      options: `{"printWidth":22,"tabWidth":4}`,
      src:     parents,
      want:    "namespace N {\n  \tinterface A\n  \t    extends\n  \t        B,\n  \t        C {}\n}\n",
    },
    {
      name:    "type parameter that fits",
      options: `{"printWidth":17,"tabWidth":4}`,
      src:     defaults,
      want:    "namespace N {\n  \tinterface A<\n  \t    T = Bbbb,\n  \t> {}\n}\n",
    },
    {
      name:    "type parameter past the width",
      options: `{"printWidth":16,"tabWidth":4}`,
      src:     defaults,
      want:    "namespace N {\n  \tinterface A<\n  \t    T =\n  \t        Bbbb,\n  \t> {}\n}\n",
    },
  })
}
