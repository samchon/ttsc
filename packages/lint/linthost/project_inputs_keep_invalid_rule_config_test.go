package linthost

import (
  "bytes"
  "encoding/json"
  "path/filepath"
  "slices"
  "strings"
  "testing"
)

// TestProjectInputsKeepInvalidRuleConfig verifies that invalid options
// preserve the configuration paths a watch needs for repair.
//
//  1. Give the import rule a malformed regular expression in a local config.
//  2. Require one diagnostic, a failed status and a distinct recovery record.
//  3. Repair the config and expect a regular snapshot again.
//
// @evidence contracts/testing.md#behavioral-verification The project input handler must expose the loaded file and its reload directory despite failed validation.
// @evidence contracts/testing.md#independent-expectations The fixture supplies the config location and invalid pattern. A failure needs code 2 and a nested record, a valid answer code 0 and top-level paths.
// @evidence contracts/testing.md#distinguishing-cases Invalid and repaired rules use the same config outside the source population. Empty globs must encode as an array for the reader.
// @evidence contracts/testing.md#execution-ownership The test calls one Go handler with private buffers and JSON in its own temporary directory. No process or watcher runs.
func TestProjectInputsKeepInvalidRuleConfig(t *testing.T) {
  root := t.TempDir()
  physical, err := filepath.EvalSymlinks(root)
  if err != nil {
    t.Fatal(err)
  }
  config := filepath.ToSlash(filepath.Join(physical, "lint.config.json"))
  args := []string{"--cwd", root, "--plugins-json", lintManifest(t)}
  for _, pattern := range []string{"[", "pkg"} {
    seedLintConfig(t, root, map[string]any{
      "rules": map[string]any{
        "no-restricted-imports": []any{"error", map[string]any{
          "patterns": []any{map[string]any{"regex": pattern}},
        }},
      },
    })
    var out, diagnostics bytes.Buffer
    code := runProjectInputsWithIO(args, &out, &diagnostics)
    var answer struct {
      ProjectInputSnapshot
      Recovery *ProjectInputSnapshot `json:"recovery"`
    }
    if err := json.Unmarshal(out.Bytes(), &answer); err != nil {
      t.Fatalf("missing config response for %q: %v, %s", pattern, err, diagnostics.String())
    }
    snapshot := answer.ProjectInputSnapshot
    if pattern == "[" {
      if code != 2 || strings.Count(diagnostics.String(), "invalid options for rule") != 1 ||
        snapshot.Root != "" || answer.Recovery == nil {
        t.Fatalf("invalid config: code=%d stdout=%s stderr=%s", code, out.String(), diagnostics.String())
      }
      snapshot = *answer.Recovery
    } else if code != 0 || answer.Recovery != nil || diagnostics.Len() != 0 {
      t.Fatalf("repaired config: code=%d stdout=%s stderr=%s", code, out.String(), diagnostics.String())
    }
    if snapshot.Root != filepath.ToSlash(physical) || snapshot.Globs == nil ||
      !slices.Contains(snapshot.ReloadDirectories, filepath.ToSlash(physical)) ||
      !slices.Contains(snapshot.Files, config) || !slices.Contains(snapshot.ReloadFiles, config) {
      t.Fatalf("config paths for %q: %+v", pattern, snapshot)
    }
  }
}
