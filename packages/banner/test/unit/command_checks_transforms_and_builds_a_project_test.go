package banner_test

import (
  "encoding/json"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestCommandChecksTransformsAndBuildsAProject verifies the three project
// commands of the banner sidecar on one project.
//
// The commands share a manifest, a Program and a preamble, and differ in what
// they publish: nothing, returned TypeScript or files. One project shows that
// difference, because a command that publishes too much leaves it in the tree
// the next assertion reads.
//
// 1. Run check and require silence and an untouched project.
// 2. Run transform, decode its payload and require the banner, the completeness declaration and still no output file.
// 3. Run build --emit and require the banner in the JavaScript and at the head of the declaration.
// 4. Name a config file that does not exist, and require each command to fail with that reason on stderr, and transform to state it in its payload too.
//
// @evidence contracts/testing.md#behavioral-verification The real command dispatch runs a strict project whose manifest names a JSON banner config. check and build end with status zero and empty streams, transform with parseable JSON whose src/main.ts carries the banner. The linked SourcePreamble's completeness declaration arrives as exactly src/main.ts without dependency edges.
// @evidence contracts/testing.md#independent-expectations The authored text, the sole cwd-relative source key and the hand-written JSDoc frame of bannerPrefix fix every expectation. Banner config files are universal host inputs, so per-file edges must be absent.
// @evidence contracts/testing.md#distinguishing-cases Only build may create dist, which the two earlier commands are checked against. A missing config file separates a failed command from one without a banner. The JavaScript may hold the banner after "use strict", while the declaration must start with it. Source maps, removeComments and executable config formats have their own cases.
// @evidence contracts/testing.md#execution-ownership utility.RunCommandWithIO runs in the Go test process on one temporary project that declares the ES5 library alone. The JSON config starts no Node, and no compiled sidecar runs.
func TestCommandChecksTransformsAndBuildsAProject(t *testing.T) {
  root := seedProject(t, map[string]string{
    "tsconfig.json": `{"compilerOptions":{"target":"ES2022","module":"commonjs","lib":["ES5"],"skipLibCheck":true,"strict":true,"declaration":true,"outDir":"dist","rootDir":"src"},"include":["src"]}`,
    "src/main.ts":   `export interface Box { value: string }` + "\n" + `export const box: Box = { value: "ok" };` + "\n",
  })
  manifest := bannerManifest(t, root, "project banner")
  run := func(command string, extra ...string) (int, string, string) {
    t.Helper()
    return runPlugin(t, append([]string{command, "--cwd=" + root, "--tsconfig=" + filepath.Join(root, "tsconfig.json"), "--plugins-json=" + manifest}, extra...)...)
  }
  requireNoOutput := func(command string) {
    t.Helper()
    for _, name := range []string{"dist", "src/main.js"} {
      if _, err := os.Stat(filepath.Join(root, filepath.FromSlash(name))); !os.IsNotExist(err) {
        t.Fatalf("%s created %s: %v", command, name, err)
      }
    }
  }

  if code, stdout, stderr := run("check", "--quiet"); code != 0 || stdout != "" || stderr != "" {
    t.Fatalf("check: code=%d stdout=%q stderr=%q", code, stdout, stderr)
  }
  requireNoOutput("check")

  code, stdout, stderr := run("transform")
  if code != 0 || stderr != "" {
    t.Fatalf("transform: code=%d stdout=%q stderr=%q", code, stdout, stderr)
  }
  var result struct {
    TypeScript           map[string]string   `json:"typescript"`
    Dependencies         map[string][]string `json:"dependencies"`
    DependenciesComplete []string            `json:"dependenciesComplete"`
  }
  if err := json.Unmarshal([]byte(strings.TrimSpace(stdout)), &result); err != nil {
    t.Fatalf("transform output is not JSON: %v\n%s", err, stdout)
  }
  if !strings.Contains(result.TypeScript["src/main.ts"], "project banner") {
    t.Fatalf("transform output misses the banner: %#v", result.TypeScript)
  }
  if len(result.DependenciesComplete) != 1 || result.DependenciesComplete[0] != "src/main.ts" {
    t.Fatalf("banner completeness = %#v, want exactly src/main.ts", result.DependenciesComplete)
  }
  if len(result.Dependencies) != 0 {
    t.Fatalf("banner config inputs became per-file dependency edges: %#v", result.Dependencies)
  }
  requireNoOutput("transform")

  if code, stdout, stderr := run("build", "--emit", "--quiet"); code != 0 || stdout != "" || stderr != "" {
    t.Fatalf("build: code=%d stdout=%q stderr=%q", code, stdout, stderr)
  }
  js := readFile(t, filepath.Join(root, "dist", "main.js"))
  dts := readFile(t, filepath.Join(root, "dist", "main.d.ts"))
  if !strings.Contains(js, bannerPrefix("project banner")) || !strings.HasPrefix(dts, bannerPrefix("project banner")) {
    t.Fatalf("build output misses the banner:\nJS:\n%s\nDTS:\n%s", js, dts)
  }

  manifest = mustJSON(t, []map[string]any{{
    "name":   "@ttsc/banner",
    "stage":  "transform",
    "config": map[string]any{"transform": "@ttsc/banner", "configFile": "missing/banner.config.json"},
  }})
  for _, command := range []string{"check", "transform", "build"} {
    code, stdout, stderr := run(command)
    // The caller of transform also reads its failures from the answer on stdout.
    const reason = "@ttsc/banner: read config file"
    if code == 0 || !strings.Contains(stderr, reason) ||
      strings.Contains(stdout, reason) != (command == "transform") || command != "transform" && stdout != "" {
      t.Errorf("%s without its config file: code=%d stdout=%q stderr=%q", command, code, stdout, stderr)
    }
  }
}
