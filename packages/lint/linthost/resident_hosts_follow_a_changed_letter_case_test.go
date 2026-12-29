//go:build !js || !wasm

package linthost

import (
  "bytes"
  "encoding/json"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"
)

// TestResidentHostsFollowAChangedLetterCase verifies that a resident check and
// an editor answer as a new process does after a source was renamed in letter
// case alone (samchon/ttsc#3689).
//
// An import that keeps the old spelling belongs to the case. The compiler then
// says that both names differ in casing only, and the file has one of them.
//
//  1. Check a project with a source whose name the rule forbids, and load it in
//     an editor's Program cache.
//  2. Rename the source to the allowed letter case and back. Report both names,
//     as a watch does for the entry that left and the one that arrived.
//  3. Compare the whole report and the file list with those of a new project.
//
// @evidence contracts/testing.md#behavioral-verification The real request handler and the editor's cache answer after each rename on disk.
// @evidence contracts/testing.md#independent-expectations The rule asks for kebab case, so the stored name decides the report, and a project that was never loaded supplies the rest.
// @evidence contracts/testing.md#distinguishing-cases An import with the stored name differs from one that keeps the old name, and the allowed name from the forbidden one. The same steps run where names in another letter case are other files.
// @evidence contracts/testing.md#execution-ownership The Go test owns its temporary projects and closes every Program. No launcher, watcher or editor starts.
func TestResidentHostsFollowAChangedLetterCase(t *testing.T) {
  runBesideOthers(t)
  for _, imported := range []string{"", "import \"./Api\";\n"} {
    root := realProjectPath(t.TempDir())
    at := func(name string) string { return filepath.Join(root, filepath.FromSlash(name)) }
    writeFile(t, at("tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"lib":["ES5"],"module":"esnext","moduleResolution":"bundler","types":[],"noEmit":true},"include":["src/*.ts"]}`)
    writeFile(t, at("lint.config.json"), `{"rules":{"unicorn/filename-case":"error"}}`)
    writeFile(t, at("src/main.ts"), imported+"export const main = 1;\n")
    writeFile(t, at("src/Api.ts"), "export const api = 1;\n")

    open := func() (check func(changed ...string) serveCheckResponse, closeProjects func()) {
      base, err := parseFixtureFlags("check-serve", []string{"--cwd", root, "--tsconfig", at("tsconfig.json"), "--plugins-json=" + lintManifest(t)}, &bytes.Buffer{}, &bytes.Buffer{})
      if err != nil {
        t.Fatal(err)
      }
      projects := newCheckServeProjects(base, root)
      return func(changed ...string) serveCheckResponse {
        t.Helper()
        line, err := json.Marshal(serveCheckRequest{Changed: changed, Complete: true})
        if err != nil {
          t.Fatal(err)
        }
        var out bytes.Buffer
        if err := projects.handle(string(line), json.NewEncoder(&out)); err != nil {
          t.Fatal(err)
        }
        var reply serveCheckResponse
        if err := json.Unmarshal(out.Bytes(), &reply); err != nil {
          t.Fatal(err)
        }
        return reply
      }, projects.close
    }
    warm, closeWarm := open()
    defer closeWarm()
    editor := newResidentProgramCache()
    defer editor.invalidate()
    opts := &lspCommandOptions{cwd: root, tsconfig: at("tsconfig.json"), process: fixtureProcess}
    edited := func() []string {
      t.Helper()
      p, diagnostics, _, err := editor.acquire(opts)
      if err != nil || p == nil || len(diagnostics) != 0 {
        t.Fatalf("editor: %v %+v", err, diagnostics)
      }
      return (&residentCheckState{program: p}).programFiles()
    }

    if first := warm(); strings.Count(first.Stderr, "[unicorn/filename-case]") != 1 {
      t.Fatalf("the forbidden name was not reported: %s", first.Stderr)
    }
    edited()
    for _, step := range []struct{ from, to string }{
      {"src/Api.ts", "src/api.ts"},
      {"src/api.ts", "src/Api.ts"},
    } {
      if err := os.Rename(at(step.from), at(step.to)); err != nil {
        t.Fatal(err)
      }
      changed := []string{at(step.from), at(step.to)}
      reply := warm(changed...)
      editor.applyChanges(changed, nil)
      cold, closeCold := open()
      want := cold()
      closeCold()
      if reply.Stderr != want.Stderr || reply.Status != want.Status || !slices.Equal(reply.ProgramFiles, want.ProgramFiles) {
        t.Errorf("import %q, renamed to %s: the resident check answers %d with %v\n%s\na new one %d with %v\n%s",
          imported, step.to, reply.Status, reply.ProgramFiles, reply.Stderr, want.Status, want.ProgramFiles, want.Stderr)
      }
      if files := edited(); !slices.Equal(files, want.ProgramFiles) {
        t.Errorf("import %q, renamed to %s: the editor holds %v, want %v", imported, step.to, files, want.ProgramFiles)
      }
    }
  }
}
