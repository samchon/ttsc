package linthost

import (
  "path/filepath"
  "testing"
)

// TestCommandFormatRechecksProjectStateForCustomRules verifies a custom
// formatter sees checker and project results after an imported type changes.
//
//  1. Format with a string import and require the contributor to leave FIRST.
//  2. Change only the import to a number and require FIRST to reach FINAL.
//  3. Reformat the settled file and count the project passes for each command.
//
// @evidence contracts/testing.md#behavioral-verification Runs the Go format command on the same project before and after an import edit. It requires the exact file and counts actual project-rule callbacks.
// @evidence contracts/testing.md#independent-expectations The fixture's number guard and staged FIRST, SECOND and FINAL edits imply one check for each no-edit command and three for the two writes and final check.
// @evidence contracts/testing.md#distinguishing-cases A string import blocks the custom rewrite. A number import requires both passes. A settled run checks once. TestCommandFormatSkipsUnusedProjectChecks owns the zero-check builtin-only case.
// @evidence contracts/testing.md#execution-ownership The linthost Go unit runs the format entry in process with a temporary project and a contributor registered through the public rule API.
func TestCommandFormatRechecksProjectStateForCustomRules(t *testing.T) {
  const frontmatter = "import { imported } from \"./dep\";\nconst value = imported;\n"
  const initial = frontmatter + "const bufferOnly = \"FIRST\";\n"
  const final = frontmatter + "const bufferOnly = \"FINAL\";\n"
  root := seedDirtyBufferFormatProject(t, initial)
  main := filepath.Join(root, "src", "main.ts")
  dependency := filepath.Join(root, "src", "dep.ts")
  args := []string{"format", "--cwd", root, "--plugins-json", lintManifest(t)}
  format := func(want string, wantChecks uint64) {
    t.Helper()
    before := dirtyBufferFormatProjectCalls.Load()
    code, stdout, stderr := captureCommandOutput(t, func() int { return run(args) })
    if code != 0 || stdout != "" || stderr != "" {
      t.Fatalf("format: code=%d stdout=%q stderr=%q", code, stdout, stderr)
    }
    assertFileText(t, main, want)
    if checks := dirtyBufferFormatProjectCalls.Load() - before; checks != wantChecks {
      t.Fatalf("project checks = %d, want %d", checks, wantChecks)
    }
  }

  writeFile(t, dependency, "export let imported = \"text\";\n")
  format(initial, 1)
  writeFile(t, dependency, "export let imported = 1;\n")
  format(final, 3)
  format(final, 1)
}
