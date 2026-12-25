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

// TestCheckIncrementalFollowsAMovedLink verifies that a later one-shot check
// decides again about a source that a link moved to equal text.
//
// The persisted findings named the text of a source and not where it lay, while
// the config patterns match its physical path.
//
//  1. Check a project that reaches one source through a directory link into the
//     directory its config names, and require that a second check lints nothing.
//  2. Move the link to a directory the config does not name and back, with
//     another process each time.
//  3. Check a project without links, and require its state to hold none.
//
// @evidence contracts/testing.md#behavioral-verification The body of the check command runs in separate invocations that share only the incremental directory.
// @evidence contracts/testing.md#independent-expectations The config names the first target alone, so where the link leads decides the report.
// @evidence contracts/testing.md#distinguishing-cases A moved link separates from an unchanged check, which lints no file, and a project with a link from one without.
// @evidence contracts/testing.md#execution-ownership Temporary project and incremental directories with buffered IO, in process, with packages supplied to the workspace discovery.
func TestCheckIncrementalFollowsAMovedLink(t *testing.T) {
  runBesideOthers(t)
  root, incremental := realProjectPath(t.TempDir()), t.TempDir()
  at := func(name string) string { return filepath.Join(root, filepath.FromSlash(name)) }
  configure := func(directory string) {
    writeFile(t, at("tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"lib":["ES2022"],"noEmit":true},"include":["src/*.ts","`+directory+`/*.ts"]}`)
  }
  configure("alias")
  writeFile(t, at("lint.config.json"), `{"files":["v1/**"],"rules":{"no-var":"error"}}`)
  writeFile(t, at("src/main.ts"), "export const main = 1;\n")
  for _, target := range []string{"v1", "v2"} {
    writeFile(t, at(target+"/one.ts"), "export var value = 1;\n")
  }
  link := at("alias")
  linkWorkspaceDirectory(t, link, at("v1"))
  t.Cleanup(func() { _ = os.Remove(link) })
  move := func(target string) func() {
    return func() {
      if err := os.Remove(link); err != nil {
        t.Fatal(err)
      }
      linkWorkspaceDirectory(t, link, at(target))
    }
  }

  for _, step := range []struct {
    name            string
    move            func()
    findings, files int
    linked          bool
  }{
    {"the first check", func() {}, 1, 1, true},
    {"an unchanged check", func() {}, 1, 0, true},
    {"the second target", move("v2"), 0, 0, true},
    {"an unchanged check after it", func() {}, 0, 0, true},
    {"the first target again", move("v1"), 1, 1, true},
    {"no link", func() { configure("v1") }, 1, 1, false},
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
    if got := strings.Count(stderr.String(), "[no-var]"); got != step.findings || observed.LintedFiles != step.files {
      t.Fatalf("%s: %d findings and %d linted files, want %d and %d\n%s",
        step.name, got, observed.LintedFiles, step.findings, step.files, stderr.String())
    }
    state, err := os.ReadFile(filepath.Join(incremental, "lint-state.json"))
    if err != nil {
      t.Fatalf("%s: %v", step.name, err)
    }
    if linked := bytes.Contains(state, []byte(`"links":`)); linked != step.linked {
      t.Fatalf("%s: the state names links = %t, want %t", step.name, linked, step.linked)
    }
  }
}
