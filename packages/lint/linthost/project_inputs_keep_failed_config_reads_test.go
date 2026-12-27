package linthost

import (
  "bytes"
  "encoding/json"
  "path/filepath"
  "slices"
  "strings"
  "testing"
)

// TestProjectInputsKeepFailedConfigReads verifies that the paths to repair
// survive both failed acquisition and a rejected input declaration.
//
//  1. Load a missing explicit config, then a broken one outside the project.
//  2. Extend a missing file, then repair it and check the successful answer.
//  3. Reject one of two declarations and expose only the configuration.
//  4. Break discovery with competing configs and require a narrow directory watch.
//
// @evidence contracts/testing.md#behavioral-verification A failed query keeps its diagnostic and returns only repair inputs. After repair the same handler publishes a normal snapshot.
// @evidence contracts/testing.md#independent-expectations The fixture names both configuration files and the project root. The protocol requires arrays even when no file or glob exists.
// @evidence contracts/testing.md#distinguishing-cases Explicit selection, inheritance, invalid JSON, missing files, a rejected URL alongside a local file and ambiguous discovery fail at different stages.
// @evidence contracts/testing.md#execution-ownership Calls the input handler with private JSON files and buffers. No loader subprocess, watcher or compiler runs.
func TestProjectInputsKeepFailedConfigReads(t *testing.T) {
  dir, err := filepath.EvalSymlinks(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
  root := filepath.Join(dir, "app")
  seedLintConfig(t, root, map[string]any{})
  config := filepath.Join(dir, "shared.json")
  base := filepath.Join(dir, "base.json")
  explicit := lintManifestWithConfig(t, map[string]any{"configFile": config})
  check := func(manifest, diagnostic string, files ...string) ProjectInputSnapshot {
    t.Helper()
    var out, stderr bytes.Buffer
    code := runProjectInputsWithIO([]string{"--cwd", root, "--plugins-json", manifest}, &out, &stderr)
    var answer struct {
      ProjectInputSnapshot
      Recovery *ProjectInputSnapshot `json:"recovery"`
    }
    if err := json.Unmarshal(out.Bytes(), &answer); err != nil {
      t.Fatalf("missing repair response for %q: %v, %s", diagnostic, err, stderr.String())
    }
    snapshot := answer.ProjectInputSnapshot
    if diagnostic != "" {
      if code != 2 || !strings.Contains(stderr.String(), diagnostic) || answer.Recovery == nil || snapshot.Root != "" {
        t.Fatalf("failure for %q: code=%d stdout=%s stderr=%s", diagnostic, code, out.String(), stderr.String())
      }
      snapshot = *answer.Recovery
    } else if code != 0 || stderr.Len() != 0 || answer.Recovery != nil {
      t.Fatalf("repair: code=%d stdout=%s stderr=%s", code, out.String(), stderr.String())
    }
    for i := range files {
      files[i] = filepath.ToSlash(files[i])
    }
    if snapshot.Root != filepath.ToSlash(root) || snapshot.Files == nil || !slices.Equal(snapshot.Files, files) ||
      !slices.Equal(snapshot.ReloadFiles, files) || snapshot.Globs == nil || len(snapshot.Globs) != 0 {
      t.Fatalf("inputs for %q: %+v, want %v", diagnostic, snapshot, files)
    }
    return snapshot
  }

  check(explicit, "read config file", config)
  writeFile(t, config, "{")
  check(explicit, "parse config file", config)
  writeFile(t, config, `{"extends":"./base.json"}`)
  check(explicit, "read config file", base, config)
  writeFile(t, base, "{}")
  check(explicit, "", base, config)
  writeFile(t, config, `{"rules":{"test/command-project-inputs":["error",{"file":"partial.txt","glob":"https://example.com/*"}]}}`)
  check(explicit, "is not a filesystem dependency", config)

  discovered := filepath.Join(root, "lint.config.json")
  writeFile(t, discovered, "{")
  check(lintManifest(t), "parse config file", discovered)
  writeFile(t, filepath.Join(root, "ttsc-lint.config.json"), "{}")
  conflict := check(lintManifest(t), "multiple lint config files")
  names := conflict.ReloadDirectoryEntries[filepath.ToSlash(root)]
  if !slices.Equal(conflict.ReloadDirectories, []string{filepath.ToSlash(root)}) ||
    !slices.Contains(names, "lint.config.json") || !slices.Contains(names, "ttsc-lint.config.json") {
    t.Fatalf("conflict discovery: %+v", conflict)
  }
}
