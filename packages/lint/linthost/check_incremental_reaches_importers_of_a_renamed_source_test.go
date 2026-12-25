//go:build !js || !wasm

package linthost

import (
  "bytes"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestCheckIncrementalReachesImportersOfARenamedSource verifies that a later
// one-shot check lints the importers of a source again whose name changed in
// letter case together with something only its details show.
//
// The saved findings are keyed by the file name, so the renamed source had no
// saved details to compare. Where the filesystem ignores the letter case, its
// importers still reach it and their references stand, so nothing told them of a
// new `@deprecated` that removeComments keeps out of the declaration output.
//
//  1. Check a project, and edit a function body twice to settle the compiler's
//     signature.
//  2. Rename the source in letter case and deprecate the function at once, and
//     require the finding in its unchanged importer.
//  3. Require the finding again from an unchanged check.
//
// @evidence contracts/testing.md#behavioral-verification The body of the check command runs in separate invocations that share only the incremental directory.
// @evidence contracts/testing.md#independent-expectations The comment on disk decides whether the call in the importer is deprecated.
// @evidence contracts/testing.md#distinguishing-cases Body edits without a finding separate from the renamed source with a new comment, and both from no edit at all.
// @evidence contracts/testing.md#execution-ownership Temporary project and incremental directories with buffered IO, in process, with packages supplied to the workspace discovery; the case is left out where the filesystem keeps both names apart.
func TestCheckIncrementalReachesImportersOfARenamedSource(t *testing.T) {
  runBesideOthers(t)
  root, incremental := realProjectPath(t.TempDir()), t.TempDir()
  at := func(name string) string { return filepath.Join(root, filepath.FromSlash(name)) }
  api := func(name, comment, body string) {
    writeFile(t, at(name), comment+"export function load(): number {\n  return "+body+";\n}\n")
  }
  api("src/api.ts", "", "1")
  if _, err := os.Stat(at("src/Api.ts")); err != nil {
    t.Skip("the filesystem keeps names apart that differ in letter case")
  }
  writeFile(t, at("tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"lib":["ES5"],"strict":true,"noEmit":true,"removeComments":true,"target":"es2022","module":"nodenext","forceConsistentCasingInFileNames":false,"types":[]},"include":["src/*.ts"]}`)
  writeFile(t, at("package.json"), `{"name":"app","type":"commonjs"}`)
  writeFile(t, at("src/user.ts"), "import { load } from \"./api.js\";\nload();\n")
  seedLintRules(t, root, map[string]string{"typescript/no-deprecated": "error"})

  for _, step := range []struct {
    name       string
    move       func()
    deprecated int
  }{
    {"the first check", func() {}, 0},
    {"an edit that settles the signature", func() { api("src/api.ts", "", "2") }, 0},
    {"an edit that moves nothing", func() { api("src/api.ts", "", "3") }, 0},
    {"a renamed source with a deprecation", func() {
      if err := os.Rename(at("src/api.ts"), at("src/Api.ts")); err != nil {
        t.Fatal(err)
      }
      api("src/Api.ts", "/** @deprecated Use another. */\n", "3")
    }, 1},
    {"an unchanged check", func() {}, 1},
  } {
    step.move()
    var stdout, stderr bytes.Buffer
    fixtureProcess.checkProject([]string{
      "--cwd=" + root,
      "--tsconfig=tsconfig.json",
      "--plugins-json=" + lintManifest(t),
      "--workspace-projects",
      "--check-observations-json=" + filepath.Join(t.TempDir(), "observations.json"),
      "--check-incremental-dir=" + incremental,
    }, &stdout, &stderr, suppliedPackages(), nil)
    if got := strings.Count(stderr.String(), "[typescript/no-deprecated]"); got != step.deprecated {
      t.Fatalf("%s: %d deprecated uses, want %d\n%s", step.name, got, step.deprecated, stderr.String())
    }
  }
}
