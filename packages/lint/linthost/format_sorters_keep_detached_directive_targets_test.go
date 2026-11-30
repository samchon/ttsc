package linthost

import "testing"

// TestFormatSortersKeepDetachedDirectiveTargets verifies that a source
// suppression and its target retain their positions across a blank line.
//
//  1. Place a TypeScript suppression before a detached comment and target.
//  2. Sort import and re-export lists with independent pairs after the target.
//  3. Compare the full output, including the suppression and divider.
//
// @evidence contracts/testing.md#behavioral-verification Both sorters keep the detached suppression, divider and annotated declaration together at their original location and sort the independent following pair.
// @evidence contracts/testing.md#independent-expectations Authored snapshots retain the first two declarations in place and swap only the final two by module specifier. The blank line still separates the comment from the target.
// @evidence contracts/testing.md#distinguishing-cases Reverse order before the pinned target would otherwise move it across its detached comment. Reverse order after it still changes. Separate tests cover ordinary attached comments.
// @evidence contracts/testing.md#execution-ownership The Go unit calls both owning formatter rules and applies their edits in-process using literal TypeScript sources.
func TestFormatSortersKeepDetachedDirectiveTargets(t *testing.T) {
  const directive = "// @ts-expect-error\n// External declaration.\n\n"
  imports := "import type { Z } from \"./z\";\n" + directive + "import type { B } from \"./b\";\n"
  importC, importD := "import type { C } from \"./c\";\n", "import type { D } from \"./d\";\n"
  assertFixSnapshot(t, "format/sort-imports", imports+importD+importC, imports+importC+importD)

  exports := "export * from \"./z\";\n" + directive + "export * from \"./b\";\n"
  exportC, exportD := "export * from \"./c\";\n", "export * from \"./d\";\n"
  assertFixSnapshot(t, "format/sort-exports", exports+exportD+exportC, exports+exportC+exportD)
}
