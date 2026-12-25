//go:build !js || !wasm

package linthost

import (
  "bytes"
  "encoding/json"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestCheckIncrementalFollowsAChangedLetterCase verifies that a later one-shot
// check lints a source again whose name changed in letter case alone.
//
// The persisted findings were keyed by the path key, which folds the letter case
// where the filesystem does. A rule about file names so kept its old answer.
//
//  1. Check a project with a source whose name the rule forbids, and require
//     that an unchanged check lints nothing.
//  2. Rename the source to the allowed letter case and back, with an unchanged
//     check after each.
//
// @evidence contracts/testing.md#behavioral-verification The body of the check command runs in separate invocations that share only the incremental directory.
// @evidence contracts/testing.md#independent-expectations The rule asks for kebab case, so the name on disk decides the report.
// @evidence contracts/testing.md#distinguishing-cases A renamed source with the same text separates from an unchanged check, which lints no file.
// @evidence contracts/testing.md#execution-ownership Temporary project and incremental directories with buffered IO, in process, with packages supplied to the workspace discovery.
func TestCheckIncrementalFollowsAChangedLetterCase(t *testing.T) {
  runBesideOthers(t)
  root, incremental := realProjectPath(t.TempDir()), t.TempDir()
  at := func(name string) string { return filepath.Join(root, filepath.FromSlash(name)) }
  writeFile(t, at("tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"lib":["ES2022"],"noEmit":true},"include":["src/*.ts"]}`)
  writeFile(t, at("lint.config.json"), `{"rules":{"unicorn/filename-case":"error"}}`)
  writeFile(t, at("src/main.ts"), "export const main = 1;\n")
  writeFile(t, at("src/Api.ts"), "export const api = 1;\n")
  rename := func(from, to string) func() {
    return func() {
      if err := os.Rename(at(from), at(to)); err != nil {
        t.Fatal(err)
      }
    }
  }

  for _, step := range []struct {
    name     string
    move     func()
    findings int
    // unchanged marks a check that must lint nothing.
    unchanged bool
  }{
    {"the first check", func() {}, 1, false},
    {"an unchanged check", func() {}, 1, true},
    {"the allowed letter case", rename("src/Api.ts", "src/api.ts"), 0, false},
    {"an unchanged check after it", func() {}, 0, true},
    {"the forbidden letter case again", rename("src/api.ts", "src/Api.ts"), 1, false},
  } {
    step.move()
    observations := filepath.Join(t.TempDir(), "observations.json")
    var stdout, stderr bytes.Buffer
    fixtureProcess.checkProject([]string{
      "--cwd=" + root,
      "--tsconfig=tsconfig.json",
      "--plugins-json=" + lintManifest(t),
      "--workspace-projects",
      "--check-observations-json=" + observations,
      "--check-incremental-dir=" + incremental,
    }, &stdout, &stderr, suppliedPackages(), nil)
    raw, err := os.ReadFile(observations)
    if err != nil {
      t.Fatalf("%s: %v\n%s", step.name, err, stderr.String())
    }
    var observed struct {
      LintedFiles int `json:"lintedFiles"`
    }
    if err := json.Unmarshal(raw, &observed); err != nil {
      t.Fatalf("%s: %v", step.name, err)
    }
    if got := strings.Count(stderr.String(), "[unicorn/filename-case]"); got != step.findings || (observed.LintedFiles == 0) != step.unchanged {
      t.Fatalf("%s: %d findings and %d linted files, want %d and none = %t\n%s",
        step.name, got, observed.LintedFiles, step.findings, step.unchanged, stderr.String())
    }
  }
}
