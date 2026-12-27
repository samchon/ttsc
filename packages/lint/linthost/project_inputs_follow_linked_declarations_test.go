//go:build !js || !wasm

package linthost

import (
  "bytes"
  "encoding/json"
  "os"
  "path/filepath"
  "slices"
  "testing"
)

// TestProjectInputsFollowLinkedDeclarations verifies that a declaration can
// wake a watch for both edits through its target and a link replacement (#3465).
//
//  1. Load a linked config declaring a missing file and an empty glob.
//  2. Move only the directory link between two identical configurations.
//  3. Break the new config. Keep its repair paths under both spellings.
//  4. Repair the config and require the same declarations at the new target.
//
// @evidence contracts/testing.md#behavioral-verification The project-inputs handler resolves a real config and runs the registered project rule before and after a link replacement.
// @evidence contracts/testing.md#independent-expectations The link and target names joined to authored suffixes define the exact sorted file, glob and reload lists.
// @evidence contracts/testing.md#distinguishing-cases Both targets have the same relative layout. Empty populations, duplicate file declarations, failure and repair expose dropped aliases or retained prior targets.
// @evidence contracts/testing.md#execution-ownership Native directory links and temporary JSON files exercise the in-process publisher without starting a watcher or loading a Program.
func TestProjectInputsFollowLinkedDeclarations(t *testing.T) {
  root, err := filepath.EvalSymlinks(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
  first, second := filepath.Join(root, "first"), filepath.Join(root, "second")
  alias := filepath.Join(root, "alias")
  const config = "lint.config.json"
  const body = `{"rules":{"test/project-inputs":["error",{"file":"alias/missing.md","glob":"alias/**/*.yaml"}]}}`
  writeFile(t, filepath.Join(first, config), body)
  writeFile(t, filepath.Join(second, config), body)
  linkWorkspaceDirectory(t, alias, first)
  manifest := lintManifestWithConfig(t, map[string]any{"configFile": filepath.Join(alias, config)})
  check := func(target string, broken bool) {
    t.Helper()
    var out, stderr bytes.Buffer
    code := runProjectInputsWithIO([]string{"--cwd", root, "--plugins-json", manifest}, &out, &stderr)
    var answer struct {
      ProjectInputSnapshot
      Recovery *ProjectInputSnapshot `json:"recovery"`
    }
    if err := json.Unmarshal(out.Bytes(), &answer); err != nil {
      t.Fatalf("decode inputs: %v, %s", err, stderr.String())
    }
    snapshot := answer.ProjectInputSnapshot
    if broken {
      if code != 2 || answer.Recovery == nil {
        t.Fatalf("expected repair inputs, got %s, %s", out.String(), stderr.String())
      }
      snapshot = *answer.Recovery
    } else if code != 0 || answer.Recovery != nil {
      t.Fatalf("load inputs: %d, %s", code, stderr.String())
    }
    var files, reload, globs []string
    for _, dir := range []string{alias, target} {
      path := filepath.ToSlash(filepath.Join(dir, config))
      files = append(files, path)
      reload = append(reload, path)
      if !broken {
        files = append(files, filepath.ToSlash(filepath.Join(dir, "missing.md")))
        globs = append(globs, filepath.ToSlash(filepath.Join(dir, "**", "*.yaml")))
      }
    }
    slices.Sort(files)
    if snapshot.Root != filepath.ToSlash(root) || !slices.Equal(snapshot.Files, files) ||
      !slices.Equal(snapshot.ReloadFiles, reload) || !slices.Equal(snapshot.Globs, globs) {
      t.Fatalf("missing linked dependency for %s: got %+v, want files=%v reload=%v globs=%v", target, snapshot, files, reload, globs)
    }
  }
  check(first, false)
  if err := os.Remove(alias); err != nil {
    t.Fatal(err)
  }
  linkWorkspaceDirectory(t, alias, second)
  check(second, false)
  writeFile(t, filepath.Join(second, config), "{")
  check(second, true)
  writeFile(t, filepath.Join(second, config), body)
  check(second, false)
}
