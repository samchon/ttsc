//go:build !js || !wasm

package linthost

import (
  "path/filepath"
  "slices"
  "strings"
  "testing"
)

// TestResidentStandaloneSiblingRetiresImportReaders verifies a workspace
// stops refreshing a sibling's imports when local lint ends (#3300).
//
//  1. Check a sibling whose boundary rule alone reads a shared directory.
//  2. Disable its lint entry, delegate to a contributor and reject an invalid
//     entry, restoring local lint between transitions.
//  3. Repeat each request without edits to check directory reads and reuse.
//
// @evidence contracts/testing.md#behavioral-verification Standalone check-serve cycles report the project finding and delegation path and count import directory reads on unchanged requests.
// @evidence contracts/testing.md#independent-expectations The consumer has only a syntax rule. The sibling has one import and one project report. Its source stays in the Program throughout.
// @evidence contracts/testing.md#distinguishing-cases Disabled and invalid entries leave the workspace lint state. Delegation retains the new engine. Returning to local lint needs a fresh resolution in each case.
// @evidence contracts/testing.md#execution-ownership The in-process resident host uses fixture workspace discovery and the registered claimedSources rule. Its shared counter requires serial execution.
func TestResidentStandaloneSiblingRetiresImportReaders(t *testing.T) {
  runAlone(t)
  root := realProjectPath(t.TempDir())
  app, api := filepath.Join(root, "app"), filepath.Join(root, "packages", "api")
  config, rules := filepath.Join(api, "tsconfig.json"), filepath.Join(api, "lint.config.json")
  writeFile(t, filepath.Join(root, "pnpm-workspace.yaml"), "packages: [app, 'packages/*']\n")
  writeFile(t, filepath.Join(app, "package.json"), `{"name":"app"}`)
  writeFile(t, filepath.Join(app, "tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"lib":["ES2022"],"target":"ES2022","module":"ESNext","moduleResolution":"Bundler"},"include":["src"]}`)
  writeFile(t, filepath.Join(app, "src", "main.ts"), "import '../../packages/api/src/app/provider';\n")
  writeFile(t, filepath.Join(app, "lint.config.json"), `{"rules":{"no-var":"error"}}`)
  writeFile(t, filepath.Join(api, "package.json"), `{"name":"api","devDependencies":{"@ttsc/lint":"*"}}`)
  writeFile(t, filepath.Join(api, "src", "app", "provider.ts"), "import '../shared/value';\n")
  writeFile(t, filepath.Join(api, "src", "shared", "value.ts"), "export {};\n")
  writeFile(t, filepath.Join(api, "claim.txt"), "local")
  opts, err := parseFixtureFlags("check-serve", []string{"--cwd", app, "--plugins-json", lintManifest(t), "--workspace-projects"}, nil, nil)
  if err != nil {
    t.Fatal(err)
  }
  state := workspaceCheckState()
  defer state.close()
  const report = "api claims"
  check := func(step string, status int, diagnostic string, delegated ...string) {
    t.Helper()
    reply := state.cycle(opts, serveCheckRequest{})
    if reply.Telemetry.ProgramLoads != 1 || reply.Status != status || !slices.Equal(reply.WorkspaceConfigs, delegated) ||
      !strings.Contains(reply.Stderr, diagnostic) || strings.Contains(reply.Stderr, report) != (diagnostic == report) {
      t.Fatalf("%s: loads %d, status %d, delegated %v\n%s", step, reply.Telemetry.ProgramLoads, reply.Status, reply.WorkspaceConfigs, reply.Stderr)
    }
  }
  local := func(step string) {
    t.Helper()
    writeFile(t, config, `{"include":["src"]}`)
    writeFile(t, rules, `{"rules":{"reuse-probe/claimed":"error","boundaries/element-types":["error",{
      "default":"allow",
      "elements":[{"type":"app","pattern":"src/app/**"},{"type":"shared","pattern":"src/shared/**"}]
    }]}}`)
    var before importTargetWork
    if state.importTargets != nil {
      before = state.importTargets.work
    }
    check(step, 2, report)
    sibling := state.siblings[config]
    if sibling == nil || sibling.projectResults.byName[claimedSources.Name()] == nil || state.importTargets.work.resolutions-before.resolutions != 1 {
      t.Fatalf("%s: expected one fresh import resolution and a project result", step)
    }
    before = state.importTargets.work
    check(step, 2, report)
    if work := state.importTargets.work; work.listings-before.listings != 1 || work.resolutions != before.resolutions {
      t.Fatalf("%s: expected one directory refresh and no new resolution", step)
    }
  }
  retire := func(step string, status int, diagnostic string, delegated ...string) {
    t.Helper()
    previous := state.siblings[config]
    check(step, status, diagnostic, delegated...)
    current := state.siblings[config]
    var engine *Engine
    if current != nil {
      engine = current.engine
    }
    before := state.importTargets.work
    check(step, status, diagnostic, delegated...)
    if listed := state.importTargets.work.listings - before.listings; listed != 0 {
      t.Fatalf("%s: standalone check listed a retired sibling import %d times", step, listed)
    }
    if len(state.importTargets.targets) != 0 || previous.fileCache.size() != 0 || len(previous.projectResults.byName) != 0 {
      t.Fatalf("%s: retained the previous sibling's results", step)
    }
    if len(delegated) == 0 {
      if state.siblings[config] != nil {
        t.Fatalf("%s: retained inactive sibling", step)
      }
    } else if engine == nil || state.siblings[config] != current || current.engine != engine {
      t.Fatalf("%s: rebuilt the delegated engine", step)
    }
  }
  local("initial")
  writeFile(t, config, `{"compilerOptions":{"plugins":[{"transform":"@ttsc/lint","enabled":false}]}}`)
  retire("disabled", 0, "")
  local("re-enabled")
  writeFile(t, rules, `{"plugins":{"custom":{"source":"./rules"}},"rules":{"custom/no-foo":"error"}}`)
  retire("delegated", 0, "", config)
  local("local again")
  writeFile(t, config, `{"compilerOptions":{"plugins":[{"transform":"@ttsc/lint","unexpected":true}]}}`)
  retire("invalid", 2, "unsupported key")
  local("repaired")
}
