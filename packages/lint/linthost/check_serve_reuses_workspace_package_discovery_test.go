//go:build !js || !wasm

package linthost

import (
  "encoding/json"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestCheckServeReusesWorkspacePackageDiscovery verifies that resident checks
// share one pnpm package discovery until a reached package needs a new answer.
//
//  1. Check a consumer importing an excluded package and a directory without
//     a package manifest twice.
//  2. Give the directory a package manifest and config, and check twice.
//  3. Add and remove a matching alias to the excluded package.
//  4. Close the state, then check a new state and the borrowed Program's
//     directory predicate across link creation.
//
// @evidence contracts/testing.md#behavioral-verification Real residentCheckState cycles run the packaged helper through a wrapper that counts its runs, and each reply reports the consumer's lint or the delegated config.
// @evidence contracts/testing.md#independent-expectations The fixture's manifest patterns, imports and created files determine the expected configs and helper runs, independently of the discovery output.
// @evidence contracts/testing.md#distinguishing-cases Stable inputs reuse the first discovery, including exclusions. A manifest or link change refreshes once. Closing a state releases its cache. The borrowed Program reports different native directory predicates before and after link creation.
// @evidence contracts/testing.md#execution-ownership Drives residentCheckState in the Go test process against a temporary workspace. The wrapper script and its run log live in the test's temporary directories.
func TestCheckServeReusesWorkspacePackageDiscovery(t *testing.T) {
  t.Setenv(pluginConfigDirEnv, "")
  helper, err := pnpmWorkspaceHelper("")
  if err != nil {
    t.Fatal(err)
  }
  scripts := t.TempDir()
  runs := filepath.Join(scripts, "runs.log")
  wrapper := filepath.Join(scripts, "counting-helper.cjs")
  quoted := func(value string) string {
    data, err := json.Marshal(value)
    if err != nil {
      t.Fatal(err)
    }
    return string(data)
  }
  writeFile(t, wrapper, `const { appendFileSync, readFileSync } = require("node:fs");
const { execFileSync } = require("node:child_process");
appendFileSync(`+quoted(runs)+`, "run\n");
process.stdout.write(execFileSync(process.execPath, [`+quoted(helper)+`, ...process.argv.slice(2)], { input: readFileSync(0) }));
`)
  t.Setenv("TTSC_PNPM_WORKSPACE_HELPER", wrapper)
  helperRuns := func() int {
    data, err := os.ReadFile(runs)
    if err != nil && !os.IsNotExist(err) {
      t.Fatal(err)
    }
    return strings.Count(string(data), "run\n")
  }

  root := realProjectPath(t.TempDir())
  app := filepath.Join(root, "app")
  legacy := filepath.Join(root, "packages", "legacy")
  web := filepath.Join(root, "packages", "web")
  writeFile(t, filepath.Join(root, "pnpm-workspace.yaml"), "packages: [app, 'packages/*', '!packages/legacy']\n")
  writeFile(t, filepath.Join(app, "tsconfig.json"), `{"files":["src/main.ts"]}`)
  writeFile(t, filepath.Join(app, "src", "main.ts"), `export { legacy } from "../../packages/legacy/src/index";
export { web } from "../../packages/web/src/index";
`)
  writeFile(t, filepath.Join(legacy, "package.json"), `{"name":"legacy"}`)
  writeFile(t, filepath.Join(legacy, "tsconfig.json"), `{"files":["src/index.ts"]}`)
  writeFile(t, filepath.Join(legacy, "src", "index.ts"), "export var legacy = 1;\n")
  writeFile(t, filepath.Join(web, "src", "index.ts"), "export var web = 1;\n")
  seedLintRules(t, app, map[string]string{"no-var": "error"})
  base, err := parseSubcommandFlagsWithIO("check-serve", []string{
    "--cwd", app, "--plugins-json", lintManifest(t), "--workspace-projects",
  }, nil, nil)
  if err != nil {
    t.Fatal(err)
  }
  state := &residentCheckState{}
  defer state.close()
  check := func(step string, runs int, configs []string) {
    t.Helper()
    reply := state.run(base, state.apply(serveCheckRequest{}))
    if !strings.HasPrefix(reply.WorkspaceInputs[filepath.Join(root, "packages")], "entries:") {
      t.Fatalf("%s: missing workspace directory witness: %v", step, reply.WorkspaceInputs)
    }
    if reply.Status != 0 && !strings.Contains(reply.Stderr, "[no-var]") || (reply.Status == 0) != (len(configs) == 2) {
      t.Fatalf("%s: unexpected lint status %d: %s", step, reply.Status, reply.Stderr)
    }
    if got := helperRuns(); got != runs || !slices.Equal(reply.WorkspaceConfigs, configs) {
      t.Fatalf("%s: helper runs=%d, want %d; configs=%v, want %v\n%s", step, got, runs, reply.WorkspaceConfigs, configs, reply.Stderr)
    }
  }

  check("first discovery", 1, nil)
  check("reuse", 1, nil)
  writeFile(t, filepath.Join(web, "package.json"), `{"name":"web"}`)
  writeFile(t, filepath.Join(web, "tsconfig.json"), `{"files":["src/index.ts"]}`)
  check("created package", 2, []string{filepath.Join(web, "tsconfig.json")})
  check("reuse the created package", 2, []string{filepath.Join(web, "tsconfig.json")})
  alias := filepath.Join(root, "packages", "included")
  linkWorkspaceDirectory(t, alias, legacy)
  t.Cleanup(func() {
    if err := os.Remove(alias); err != nil && !os.IsNotExist(err) {
      t.Error(err)
    }
  })
  check("new alias", 3, []string{filepath.Join(legacy, "tsconfig.json"), filepath.Join(web, "tsconfig.json")})
  if err := os.Remove(alias); err != nil {
    t.Fatal(err)
  }
  check("removed alias", 4, []string{filepath.Join(web, "tsconfig.json")})
  state.close()
  check("closed state", 5, []string{filepath.Join(web, "tsconfig.json")})
  var linked LoadedProgramCheckState
  borrowed := func(want int) string {
    t.Helper()
    program := state.program
    report, err := linked.CheckLoadedProgram(program.tsProgram, program.parsed, nil, osvfs.FS(), []string{
      "--cwd", app, "--plugins-json", lintManifest(t), "--workspace-projects",
    })
    if err != nil || len(report.WorkspaceConfigs) != want {
      t.Fatalf("borrowed check: configs=%v complete=%t err=%v", report.WorkspaceConfigs, report.Observations.Complete, err)
    }
    parent := filepath.Dir(alias)
    entries, err := os.ReadDir(parent)
    if err != nil {
      t.Fatal(err)
    }
    if expected, actual := report.WorkspaceInputs[parent], packageDirectoryObservation(parent, entries); expected != actual {
      t.Errorf("watch and native directory witnesses disagree: %s != %s (%v)", expected, actual, entries)
    }
    if !report.Observations.Complete {
      t.Errorf("incomplete borrowed check with %d delegated projects", want)
    }
    for _, predicate := range report.Observations.InputObservations[filepath.Dir(alias)].NativePredicates {
      if predicate.Kind == "directory" {
        return predicate.Digest
      }
    }
    t.Fatal("no native wildcard directory proof")
    return ""
  }
  before := borrowed(1)
  if borrowed(1) != before || helperRuns() != 6 {
    t.Fatal("the linked check did not reuse unchanged workspace membership")
  }
  linkWorkspaceDirectory(t, alias, legacy)
  if borrowed(2) == before {
    t.Fatal("creating a workspace alias preserved the native directory proof")
  }
}
