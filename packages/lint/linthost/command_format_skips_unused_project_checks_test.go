package linthost

import (
  "os"
  "path/filepath"
  "testing"
  "time"
)

// TestCommandFormatSkipsUnusedProjectChecks verifies builtin-only formatting
// writes the needed edits without running an unrelated project rule.
//
// 1. Format an unterminated statement with an ordinary project rule enabled.
// 2. Require the authored edit and zero project callbacks.
// 3. Format the settled file and require the same bytes and write timestamp.
//
// @evidence contracts/testing.md#behavioral-verification The actual format command edits the project file once, never runs the registered unrelated project callback, then preserves settled bytes and timestamp on a second invocation.
// @evidence contracts/testing.md#independent-expectations The authored semicolon, unchanged project callback counter and pinned old mtime distinguish useful writes from redundant checking and rewriting. The custom formatter test independently requires the same producer's actual project result.
// @evidence contracts/testing.md#distinguishing-cases The dirty file requires an edit and the settled file requires none. Both use only builtin format rules alongside an enabled ordinary project rule. Custom format rules with project dependencies have a separate actual editor case.
// @evidence contracts/testing.md#execution-ownership This Go unit calls the format command and observes the public project-rule callback and native file metadata in process, with no external formatter or producer.
func TestCommandFormatSkipsUnusedProjectChecks(t *testing.T) {
  root := seedLintProject(t, "const value = 1\n")
  file := filepath.Join(root, "src", "main.ts")
  seedLintConfig(t, root, map[string]any{
    "format": map[string]any{"semi": true},
    "rules":  map[string]any{dirtyBufferFormatProjectName: "error"},
  })
  beforeCalls := dirtyBufferFormatProjectCalls.Load()
  format := func() {
    t.Helper()
    code, stdout, stderr := captureCommandOutput(t, func() int {
      return run([]string{"format", "--cwd", root, "--plugins-json", lintManifest(t)})
    })
    if code != 0 || stdout != "" || stderr != "" {
      t.Fatalf("format command: code=%d stdout=%q stderr=%q", code, stdout, stderr)
    }
    assertFileText(t, file, "const value = 1;\n")
  }
  format()

  stamp := time.Date(2000, 1, 1, 0, 0, 0, 0, time.UTC)
  if err := os.Chtimes(file, stamp, stamp); err != nil {
    t.Fatal(err)
  }
  before, err := os.Stat(file)
  if err != nil {
    t.Fatal(err)
  }
  format()
  after, err := os.Stat(file)
  if err != nil {
    t.Fatal(err)
  }
  if !after.ModTime().Equal(before.ModTime()) {
    t.Fatalf("settled file was rewritten: %s to %s", before.ModTime(), after.ModTime())
  }
  if calls := dirtyBufferFormatProjectCalls.Load() - beforeCalls; calls != 0 {
    t.Fatalf("builtin format ran an unrelated project rule %d times", calls)
  }
}
