package linthost

import (
  "crypto/sha256"
  "fmt"
  "path/filepath"
  "testing"

  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestCheckLoadedProgramKeepsCurrentConfigEvidence verifies that reusing
// findings does not reuse an earlier configuration's input proof (#3463).
//
//  1. Check a borrowed Program with a warning inherited from a JSON file.
//  2. Change whitespace, then select another base with the same policy.
//  3. Change severity in that base and require a new engine and diagnostic.
//
// @evidence contracts/testing.md#behavioral-verification The same Program and state serve every check. Diagnostics, engine builds, file cache hits and published input predicates are inspected together.
// @evidence contracts/testing.md#independent-expectations SHA-256 of the authored bytes defines each digest. The var declaration violates the sole configured rule at its selected severity.
// @evidence contracts/testing.md#distinguishing-cases A byte edit and an inheritance change leave findings equal but need different proofs. The final policy change must invalidate findings.
// @evidence contracts/testing.md#execution-ownership One in-process fixture owns the temporary project and closes the borrowed Program after the final check.
func TestCheckLoadedProgramKeepsCurrentConfigEvidence(t *testing.T) {
  runAlone(t)
  t.Setenv(pluginConfigDirEnv, "")
  t.Setenv("TTSC_LINT_DISABLE_CONFIG_CACHE", "")
  root := realProjectPath(seedLintProject(t, "export var value = 1;\n"))
  config := filepath.Join(root, "lint.config.json")
  first, second := filepath.Join(root, "first.json"), filepath.Join(root, "second.json")
  const warning = `{"rules":{"no-var":"warn"}}`
  const failure = `{"rules":{"no-var":"error"}}`
  const initial = `{"extends":"./first.json"}`
  const moved = `{"extends":"./second.json"}`
  writeFile(t, first, warning)
  writeFile(t, second, warning)
  writeFile(t, config, initial)
  prog, diagnostics, err := loadFixtureProgram(t, root, loadProgramOptions{forceNoEmit: true, needsRuleChecker: true})
  if err != nil || len(diagnostics) != 0 || prog == nil {
    t.Fatalf("load Program: diagnostics=%v err=%v", diagnostics, err)
  }
  defer prog.close()
  args := []string{"--cwd", root, "--plugins-json", lintManifest(t)}
  fs := osvfs.FS()
  var state LoadedProgramCheckState
  check := func(body, base, policy string, builds int) {
    t.Helper()
    hits := state.fileCache.hits.Load()
    result, err := state.CheckLoadedProgram(prog.tsProgram, prog.parsed, prog.checker, fs, args, LoadedProgramHistory{})
    if err != nil || len(result.Diagnostics) != 1 || result.Diagnostics[0].IsError() != (policy == failure) ||
      !result.Observations.Complete || state.engineBuilds != builds {
      t.Fatalf("policy %s: result=%+v builds=%d err=%v", policy, result, state.engineBuilds, err)
    }
    if body != initial && policy == warning && state.fileCache.hits.Load() <= hits {
      t.Errorf("equivalent policy missed the file cache for %s", body)
    }
    observed := result.Observations.InputObservations
    for path, content := range map[string]string{config: body, base: policy} {
      predicates := observed[path].NativePredicates
      digest := fmt.Sprintf("%x", sha256.Sum256([]byte(content)))
      if len(predicates) != 1 || predicates[0].Digest != digest {
        t.Errorf("stale borrowed configuration proof for %s: got %+v, want %s", path, predicates, digest)
      }
    }
    if _, stale := observed[first]; base == second && stale {
      t.Errorf("retained prior base %s after moving to %s", first, second)
    }
  }
  check(initial, first, warning, 1)
  writeFile(t, config, initial+"\n")
  check(initial+"\n", first, warning, 1)
  writeFile(t, config, moved)
  check(moved, second, warning, 1)
  writeFile(t, second, failure)
  check(moved, second, failure, 2)
}
