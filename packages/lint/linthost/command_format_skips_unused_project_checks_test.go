package linthost

import (
  "os"
  "path/filepath"
  "testing"
  "time"
)

// TestCommandFormatSkipsUnusedProjectChecks verifies builtin-only formatting
// writes the needed edits without running an unrelated project rule or loading
// a file the project did not select.
//
//  1. Format an unterminated statement with an ordinary project rule enabled and
//     an import that leaves the project.
//  2. Require the authored edit, zero project callbacks, one loaded file and one
//     parse for the second pass.
//  3. Format the settled file and require the same bytes, the same write
//     timestamp and a single walk.
//
// @evidence contracts/testing.md#behavioral-verification The actual format command edits the project file once, never runs the registered unrelated project callback, then preserves settled bytes and timestamp on a second invocation. Its work counters cover loaded files, walks, parses and writes.
// @evidence contracts/testing.md#independent-expectations The authored semicolon, unchanged project callback counter and pinned old mtime distinguish useful writes from redundant checking and rewriting. One selected file needs one load; one edit needs one parse and a walk that confirms it. The custom formatter test independently requires the same producer's actual project result.
// @evidence contracts/testing.md#distinguishing-cases The dirty file requires an edit and the settled file requires none. Both use only builtin format rules alongside an enabled ordinary project rule. The import and the default libraries would raise the load count. Custom format rules with project dependencies have a separate actual editor case.
// @evidence contracts/testing.md#execution-ownership This Go unit calls the format command and observes the public project-rule callback and native file metadata in process, with no external formatter or producer.
func TestCommandFormatSkipsUnusedProjectChecks(t *testing.T) {
  root := seedLintProject(t, "import \"../outside\";\nconst value = 1\n")
  file := filepath.Join(root, "src", "main.ts")
  writeFile(t, filepath.Join(root, "outside.ts"), "export const outside = 1\n")
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"files":["src/main.ts"]}`)
  var work formatWork
  formatObserved = &work
  t.Cleanup(func() { formatObserved = nil })
  seedLintConfig(t, root, map[string]any{
    "format": map[string]any{"semi": true},
    "rules":  map[string]any{dirtyBufferFormatProjectName: "error"},
  })
  beforeCalls := dirtyBufferFormatProjectCalls.Load()
  format := func(want formatWork) {
    t.Helper()
    work = formatWork{}
    code, stdout, stderr := runCommand(t, []string{"format", "--cwd", root, "--plugins-json", lintManifest(t)})
    if code != 0 || stdout != "" || stderr != "" {
      t.Fatalf("format command: code=%d stdout=%q stderr=%q", code, stdout, stderr)
    }
    assertFileText(t, file, "import \"../outside\";\nconst value = 1;\n")
    if work != want {
      t.Fatalf("format work = %+v, want %+v", work, want)
    }
  }
  format(formatWork{Loaded: 1, Walks: 2, Parsed: 1, Written: 1})

  stamp := time.Date(2000, 1, 1, 0, 0, 0, 0, time.UTC)
  if err := os.Chtimes(file, stamp, stamp); err != nil {
    t.Fatal(err)
  }
  before, err := os.Stat(file)
  if err != nil {
    t.Fatal(err)
  }
  format(formatWork{Loaded: 1, Walks: 1})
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
