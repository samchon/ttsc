package linthost

import "testing"

// TestFormatSortImportsPreservesCommentsBetweenImports verifies statement
// comment ownership while sorting imports.
//
//  1. Parse a file with a header, attached comments and a detached divider.
//  2. Verify default options preserve runtime import order.
//  3. Enable runtime sorting and compare the full result, then check stability.
//
// @evidence contracts/testing.md#behavioral-verification Applying the rule moves attached leading and trailing comments with their imports and keeps the header and detached divider in place.
// @evidence contracts/testing.md#independent-expectations Authored output fixes lexical order on each side of the divider, including comment positions.
// @evidence contracts/testing.md#distinguishing-cases The original runtime imports produce no findings by default. Unsafe mode moves adjacent imports on both sides of a detached divider, and the result produces no findings on reparse.
// @evidence contracts/testing.md#execution-ownership The Go unit uses the parser, rule engine and native edit applier in-process against one temporary source per assertion.
func TestFormatSortImportsPreservesCommentsBetweenImports(t *testing.T) {
  source := "// File header.\n" +
    "import zebra from \"zebra\"; // zebra note\n" +
    "// alpha note\n" +
    "import alpha from \"alpha\";\n" +
    "// Second section.\n\n" +
    "import delta from \"delta\";\n" +
    "import beta from \"beta\";\n"
  expected := "// File header.\n" +
    "// alpha note\n" +
    "import alpha from \"alpha\";\n" +
    "import zebra from \"zebra\"; // zebra note\n" +
    "// Second section.\n\n" +
    "import beta from \"beta\";\n" +
    "import delta from \"delta\";\n"
  const unsafe = "{\"unsafeSortRuntimeImports\":true}"
  assertRuleSkipsSource(t, "format/sort-imports", source)
  assertFixSnapshotWithOptions(t, "format/sort-imports", source, unsafe, expected)
  assertRuleSkipsSourceWithOptions(t, "format/sort-imports", expected, unsafe)
}
