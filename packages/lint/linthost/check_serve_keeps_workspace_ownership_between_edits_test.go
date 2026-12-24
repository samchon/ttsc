//go:build !js || !wasm

package linthost

import (
  "fmt"
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestCheckServeKeepsWorkspaceOwnershipBetweenEdits verifies a resident check
// probes the package manifests of a directory once, and again after any change
// that can move ownership (#2175).
//
// Every request once probed every directory of the imported sources and its
// parents again, even for an edit inside a function body.
//
//  1. Check a project that imports a workspace package, and count the manifest
//     probes of each following request.
//  2. Edit a body, import a file of a known directory, then one of a new
//     directory.
//  3. Create and delete each kind of manifest, move a package link, and send a
//     request that does not name every change.
//  4. Repeat the body edit and one ownership change through the linked route.
//  5. Report an ownership change to a linked check whose rules do not load, and
//     require it in the next one.
//
// @evidence contracts/testing.md#behavioral-verification Real check cycles of both routes lint a package's source under its own configuration or the consumer's, depending on the files on disk.
// @evidence contracts/testing.md#independent-expectations pnpm's package rules and the fixture decide the owner of the imported source; probe counts follow from the directories a request adds.
// @evidence contracts/testing.md#distinguishing-cases Body edits, known and new directories, every manifest name, a nested workspace, a config, workspace patterns, a package link, an uncertified request and a report to a check that fails separate reuse from each invalidation.
// @evidence contracts/testing.md#execution-ownership In-process requests over a temporary workspace with a supplied package list.
func TestCheckServeKeepsWorkspaceOwnershipBetweenEdits(t *testing.T) {
  runBesideOthers(t)
  root := realProjectPath(t.TempDir())
  app, web := filepath.Join(root, "app"), filepath.Join(root, "packages", "web")
  manifest := filepath.Join(root, "pnpm-workspace.yaml")
  main := filepath.Join(app, "src", "main.ts")
  imports := []string{"../../packages/web/src/index"}
  writeMain := func(body int) {
    t.Helper()
    var text strings.Builder
    for i, specifier := range imports {
      fmt.Fprintf(&text, "export * as m%d from %q;\n", i, specifier)
    }
    fmt.Fprintf(&text, "export const body = () => %d;\n", body)
    writeFile(t, main, text.String())
  }
  writeFile(t, manifest, "packages: [app, 'packages/*']\n")
  writeFile(t, filepath.Join(app, "tsconfig.json"), `{"compilerOptions":{"checkers":1,"skipDefaultLibCheck":true,"lib":["ES2022"]},"files":["src/main.ts"]}`)
  writeFile(t, filepath.Join(app, "package.json"), `{"name":"app"}`)
  writeFile(t, filepath.Join(web, "package.json"), `{"name":"web"}`)
  writeFile(t, filepath.Join(web, "tsconfig.json"), `{"files":["src/index.ts"]}`)
  writeFile(t, filepath.Join(web, "src", "index.ts"), "export var index = 1;\n")
  writeFile(t, filepath.Join(web, "src", "other.ts"), "export var other = 1;\n")
  writeFile(t, filepath.Join(web, "src", "nested", "deep", "leaf.ts"), "export var leaf = 1;\n")
  writeMain(0)
  seedLintRules(t, app, map[string]string{"no-var": "error"})
  args := []string{"--cwd", app, "--plugins-json", lintManifest(t), "--workspace-projects"}
  base, err := parseFixtureFlags("check-serve", args, nil, nil)
  if err != nil {
    t.Fatal(err)
  }
  state := workspaceCheckState()
  defer state.close()

  // request reports the probes it made and whether it kept the index.
  request := func(step string, req serveCheckRequest, findings int) (probes int, kept bool) {
    t.Helper()
    before, stats := state.ownership.inputs, 0
    if before != nil {
      stats = before.stats
    }
    reply := state.run(base, state.apply(req))
    if got := strings.Count(reply.Stderr, "[no-var]"); got != findings {
      t.Fatalf("%s: %d consumer findings, want %d\n%s", step, got, findings, reply.Stderr)
    }
    if _, ok := reply.WorkspaceInputs[filepath.Join(web, "src", "package.json")]; !ok {
      t.Fatalf("%s: the reply lacks an ownership input: %v", step, reply.WorkspaceInputs)
    }
    if before != state.ownership.inputs {
      return state.ownership.inputs.stats, false
    }
    return before.stats - stats, true
  }
  edit := func(step string, findings, probes int) {
    t.Helper()
    if got, kept := request(step, serveCheckRequest{Changed: []string{main}, Complete: true}, findings); !kept || got != probes {
      t.Fatalf("%s: kept=%t with %d probes, want %d", step, kept, got, probes)
    }
  }

  // The package lints its own source without a rule, so nothing is reported.
  if probes, kept := request("the first check", serveCheckRequest{Complete: true}, 0); kept || probes == 0 {
    t.Fatalf("the first check: kept=%t probes=%d", kept, probes)
  }
  writeMain(1)
  edit("a body edit", 0, 0)
  imports = append(imports, "../../packages/web/src/other")
  writeMain(2)
  edit("an import from a known directory", 0, 0)
  imports = append(imports, "../../packages/web/src/nested/deep/leaf")
  writeMain(3)
  // nested and nested/deep each ask for a workspace file and three manifests.
  edit("an import from a new directory", 0, 2*4)

  // change applies one filesystem change and reports it by name.
  change := func(step, path, content string, findings int) {
    t.Helper()
    if content == "" {
      if err := os.Remove(path); err != nil {
        t.Fatal(err)
      }
    } else {
      writeFile(t, path, content)
    }
    if _, kept := request(step, serveCheckRequest{Changed: []string{path}, External: []string{path}, Complete: true}, findings); kept {
      t.Fatalf("%s kept the ownership index", step)
    }
    writeMain(findings)
    edit("a body edit after "+step, findings, 0)
  }
  nested := filepath.Join(web, "src", "nested")
  for name, content := range map[string]string{
    "package.json":  `{"name":"nested"}`,
    "package.json5": "{name: 'nested'}\n",
    "package.yaml":  "name: nested\n",
  } {
    // A directory with its own manifest and no config is a package no listed
    // pattern includes; its source stays with the enclosing package until the
    // config makes it a project of nobody.
    file := filepath.Join(nested, name)
    config := filepath.Join(nested, "tsconfig.json")
    change("creating a nested tsconfig.json beside no manifest", config, `{"files":[]}`, 0)
    change("creating a nested "+name, file, content, 1)
    change("deleting the nested "+name, file, "", 0)
    change("deleting the nested tsconfig.json", config, "", 0)
  }
  change("creating a nested pnpm-workspace.yaml", filepath.Join(nested, "pnpm-workspace.yaml"), "packages: []\n", 1)
  change("deleting the nested pnpm-workspace.yaml", filepath.Join(nested, "pnpm-workspace.yaml"), "", 0)
  change("deleting the package's tsconfig.json", filepath.Join(web, "tsconfig.json"), "", 3)
  change("creating the package's tsconfig.json", filepath.Join(web, "tsconfig.json"), `{"files":["src/index.ts"]}`, 0)
  change("excluding the package", manifest, "packages: [app, 'packages/*', '!packages/web']\n", 3)

  // A link inside the workspace selects the excluded package again.
  alias := filepath.Join(root, "packages", "alias")
  linkWorkspaceDirectory(t, alias, web)
  t.Cleanup(func() { _ = os.Remove(alias) })
  if _, kept := request("a new package link", serveCheckRequest{Changed: []string{alias}, External: []string{alias}, Complete: true}, 0); kept {
    t.Fatal("a new package link kept the ownership index")
  }
  // The packages are validated even without an event for the link.
  if err := os.Remove(alias); err != nil {
    t.Fatal(err)
  }
  writeFile(t, filepath.Join(root, "packages", "empty", "package.json"), `{"name":"empty"}`)
  linkWorkspaceDirectory(t, alias, filepath.Join(root, "packages", "empty"))
  if _, kept := request("a redirected package link", serveCheckRequest{Complete: true}, 3); kept {
    t.Fatal("a redirected package link kept the ownership index")
  }

  // A watcher that lost events names no change, or not every change.
  writeFile(t, manifest, "packages: [app, 'packages/*']\n")
  if _, kept := request("a request after lost events", serveCheckRequest{Changed: []string{main}}, 0); kept {
    t.Fatal("a request without certified changes kept the ownership index")
  }

  linked := LoadedProgramCheckState{discovery: suppliedPackages()}
  var changed []string
  complete := true
  borrowed := func(step string, findings int) {
    t.Helper()
    report, err := linked.CheckLoadedProgram(state.program.tsProgram, state.program.parsed, nil, osvfs.FS(), args, LoadedProgramHistory{
      Changes: func() ([]string, bool) { return changed, complete },
    })
    if err != nil || len(report.Diagnostics) != findings || !report.Observations.Complete {
      t.Fatalf("%s: %d findings, want %d, complete=%t, %v", step, len(report.Diagnostics), findings, report.Observations.Complete, err)
    }
    if report.Observations.InputObservations[filepath.Join(web, "src", "package.json")].Stat == nil {
      t.Fatalf("%s: the input proof lacks an ownership input", step)
    }
  }
  borrowed("the first linked check", 0)
  inputs := linked.ownership.inputs
  probes := inputs.stats
  changed = []string{main}
  borrowed("a linked body edit", 0)
  if linked.ownership.inputs != inputs || inputs.stats != probes {
    t.Fatal("a linked body edit probed ownership again")
  }
  writeFile(t, manifest, "packages: [app]\n")
  changed = []string{manifest}
  borrowed("a linked pattern change", 3)
  writeFile(t, manifest, "packages: [app, 'packages/*']\n")
  changed, complete = nil, false
  borrowed("a linked check after lost events", 0)

  // A second config beside the first fails the rules, and the report that also
  // named the package's config does not come again.
  second, packageConfig := filepath.Join(app, "lint.config.js"), filepath.Join(web, "tsconfig.json")
  writeFile(t, second, "module.exports = {};\n")
  if err := os.Remove(packageConfig); err != nil {
    t.Fatal(err)
  }
  if _, err := linked.CheckLoadedProgram(state.program.tsProgram, state.program.parsed, nil, osvfs.FS(), args, LoadedProgramHistory{
    Changes: func() ([]string, bool) { return []string{second, packageConfig}, true },
  }); err == nil {
    t.Fatal("two lint configs in one directory loaded")
  }
  if err := os.Remove(second); err != nil {
    t.Fatal(err)
  }
  changed, complete = []string{second}, true
  borrowed("a linked check after the rules load again", 3)
}
