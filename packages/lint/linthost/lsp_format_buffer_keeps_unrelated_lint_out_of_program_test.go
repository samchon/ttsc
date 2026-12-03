package linthost

import (
  "encoding/json"
  "path/filepath"
  "strings"
  "testing"
)

// TestLSPFormatBufferKeepsUnrelatedLintOutOfProgram verifies a dirty buffer
// with only builtin formatters needs no compiler Program.
//
// 1. Format a dirty buffer with checker rules and an unavailable compiler input.
// 2. Require the exact editor edit and unchanged disk twin.
// 3. Reject invalid options for an ordinary lint rule before formatting.
//
// @evidence contracts/testing.md#behavioral-verification The real lsp-execute-command validates the lint configuration and returns authored semicolon edits with the disk file unchanged. Configured project callbacks stay at zero, and the compiler config's absent root would fail if unrelated lint forced Program loading.
// @evidence contracts/testing.md#independent-expectations Authored buffer lines and disk text define separate exact results. The invalid no-var option has a literal expected error and nonzero exit.
// @evidence contracts/testing.md#distinguishing-cases The successful builtin format carries an ordinary checker rule and an unusable compiler config. A separate invalid lint option must still fail validation. The checker-backed contributor test owns the seeded workspace and project result.
// @evidence contracts/testing.md#execution-ownership The Go unit drives the actual lint host command with content-stdin and JSON config fixtures in process. No external producer or installed editor participates.
func TestLSPFormatBufferKeepsUnrelatedLintOutOfProgram(t *testing.T) {
  const (
    disk   = "const diskOnly = 1;\n"
    buffer = "const bufferOnly = 2\n"
    want   = "const bufferOnly = 2;\n"
  )
  root := seedLintProject(t, disk)
  target := filepath.Join(root, "src", "main.ts")
  uri := lintTestFileURI(t, target)
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"files":["src/missing.ts"]}`)

  t.Run("builtin edits do not load a Program", func(t *testing.T) {
    seedLintConfig(t, root, map[string]any{
      "format": map[string]any{"semi": true},
      "rules": map[string]any{
        "typescript/await-thenable":  "error",
        dirtyBufferFormatProjectName: "error",
      },
    })
    before := dirtyBufferFormatProjectCalls.Load()
    if got := executeLSPFormatBufferAppliedTextForTest(t, root, uri, buffer, buffer); got != want {
      t.Fatalf("formatted buffer = %q, want %q", got, want)
    }
    assertFileText(t, target, disk)
    if count := dirtyBufferFormatProjectCalls.Load() - before; count != 0 {
      t.Fatalf("builtin buffer format ran an unrelated project rule %d times", count)
    }
  })

  t.Run("invalid lint options still fail before formatting", func(t *testing.T) {
    seedLintConfig(t, root, map[string]any{
      "format": map[string]any{"semi": true},
      "rules": map[string]any{
        "no-var": []any{"error", map[string]any{"unexpected": true}},
      },
    })
    args, err := json.Marshal([]string{uri})
    if err != nil {
      t.Fatal(err)
    }
    code, stdout, stderr := captureCommandOutputWithStdin(t, buffer, func() int {
      return run([]string{"lsp-execute-command", "--cwd", root,
        "--plugins-json", lintManifest(t), "--command", commandFormatDocument,
        "--arguments-json", string(args), "--content-stdin"})
    })
    if code != 2 || stdout != "" || !strings.Contains(stderr, `invalid options for rule "no-var": rule does not accept options`) {
      t.Fatalf("invalid lint configuration: code=%d stdout=%q stderr=%q", code, stdout, stderr)
    }
    assertFileText(t, target, disk)
  })
}
