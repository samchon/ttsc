package linthost

import (
  "path/filepath"
  "slices"
  "testing"
)

// TestLSPFixAllLeavesSuggestionOnlyRewritesUnchanged verifies source.fixAll.ttsc
// consumes only Finding.Fix and returns no workspace edit for the two opt-in
// rewrites.
//
// Fix-all applies what nobody chose. A rewrite that a rule only suggests has to
// stay with the author.
//
//  1. Seed one source with a needless `await` and a banned directive.
//  2. Require quick fixes to offer both suggestions, by their titles.
//  3. Run fix-all and require no edit and the original bytes on disk.
//
// @evidence contracts/testing.md#behavioral-verification Quick fixes offer the await-thenable and ban-ts-comment suggestions, while fix-all over the same source returns no edit and leaves the disk source unchanged.
// @evidence contracts/testing.md#independent-expectations The authored titles, the nil edit and the original source are literals. The dedicated action entries specify what each accepted suggestion writes.
// @evidence contracts/testing.md#distinguishing-cases Two different manual-only suggestions in the same source reject either automatic directive replacement or await deletion. Both are offered first, so a rule that reported nothing fails.
// @evidence contracts/testing.md#execution-ownership The in-process Go checker and fix-all path inspect this fixture without executing JavaScript or compiling an installed plugin.
func TestLSPFixAllLeavesSuggestionOnlyRewritesUnchanged(t *testing.T) {
  source := `// @ts-ignore: the next line is intentionally error-free
const value: number = 1;
async function main(): Promise<void> {
  await value;
}
void main();
`
  root := seedLintProject(t, source)
  seedLintConfig(t, root, map[string]any{
    "rules": map[string]any{
      "typescript/await-thenable": "error",
      "typescript/ban-ts-comment": "error",
    },
  })
  file := filepath.Join(root, "src", "main.ts")
  uri := lintTestFileURI(t, file)
  offered := []string{}
  for _, action := range runLSPCodeActionsForRangeForTest(
    t,
    root,
    uri,
    `{"start":{"line":0,"character":0},"end":{"line":6,"character":0}}`,
    `{"only":["quickfix"]}`,
  ) {
    offered = append(offered, action.Title)
  }
  slices.Sort(offered)
  if want := []string{"Remove unnecessary `await`.", `Replace "@ts-ignore" with "@ts-expect-error".`}; !slices.Equal(offered, want) {
    t.Fatalf("offered suggestions = %q, want %q", offered, want)
  }
  if edit := executeLSPCommandEditForTest(t, root, uri, commandLintFixAll); edit != nil {
    t.Fatalf("source.fixAll.ttsc returned suggestion edits: %+v", edit)
  }
  assertFileText(t, file, source)
}
