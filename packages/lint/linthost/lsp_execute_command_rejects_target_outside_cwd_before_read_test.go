package linthost

import (
  "encoding/json"
  "path/filepath"
  "strings"
  "testing"
)

// TestLSPExecuteCommandRejectsTargetOutsideCwdBeforeRead verifies command
// targets stay within the project boundary.
//
// LSP command arguments come from editor JSON-RPC. The sidecar should reject a
// file URI outside `--cwd` before reading that path, so malformed requests do
// not touch arbitrary files just to discover they cannot be copied.
//
//  1. Seed a normal lint project, and name a file outside of it that does not
//     exist.
//  2. Execute `ttsc.lint.fixAll` for that outside URI.
//  3. Require the rejection by the project boundary, not a missing file.
//
// @evidence contracts/testing.md#behavioral-verification Fix-all rejects a target outside cwd with the authored workspace-boundary error, although no file stands there.
// @evidence contracts/testing.md#independent-expectations The authored outside URI and required outside-cwd error establish project-boundary rejection independently of a platform's text for a missing file.
// @evidence contracts/testing.md#distinguishing-cases The target is absent for every account and on every system, so a command that reads or looks up the file first ends with another error.
// @evidence contracts/testing.md#execution-ownership Calls run lsp-execute-command with fix-all in process on a URI outside the project and inspects the captured stderr on every system; no editor or built host is started.
func TestLSPExecuteCommandRejectsTargetOutsideCwdBeforeRead(t *testing.T) {
  root := seedLintProject(t, "var legacy = 1;\n")
  seedLintRules(t, root, map[string]string{"no-var": "error"})
  uri := lintTestFileURI(t, filepath.Join(t.TempDir(), "outside.ts"))
  argsJSON, err := json.Marshal([]string{uri})
  if err != nil {
    t.Fatal(err)
  }

  code, _, stderr := runCommand(t, []string{
    "lsp-execute-command",
    "--cwd", root,
    "--plugins-json", lintManifest(t),
    "--command", commandLintFixAll,
    "--arguments-json", string(argsJSON),
  })
  if code == 0 {
    t.Fatal("outside-cwd command unexpectedly succeeded")
  }
  if !strings.Contains(stderr, "outside cwd") {
    t.Fatalf("outside-cwd rejection should happen before read, stderr=%q", stderr)
  }
}
