package linthost

import (
  "path/filepath"
  "testing"
)

// TestResidentBoundaryPackageKeepsItsResult verifies an unaffected workspace
// package reuses its whole result when a boundary rule is enabled (#2170).
//
// One edit used to walk the boundary rules of every reached package.
//
//  1. Check two packages that both enable a boundary rule.
//  2. Edit a body in the consumer.
//  3. Require the other package's whole result to be reused, and its files
//     not to be walked.
//
// @evidence contracts/testing.md#behavioral-verification A real resident cycle over a temporary workspace reports the boundary findings of a cold check.
// @evidence contracts/testing.md#independent-expectations The sibling's whole-result counter and its file-walk counter are the package's own.
// @evidence contracts/testing.md#distinguishing-cases The first check walks both packages; the later edit walks only the consumer.
// @evidence contracts/testing.md#execution-ownership In-process check over temporary files.
func TestResidentBoundaryPackageKeepsItsResult(t *testing.T) {
  t.Setenv(pluginConfigDirEnv, "")
  root := realProjectPath(t.TempDir())
  app, api := filepath.Join(root, "app"), filepath.Join(root, "packages", "api")
  main := filepath.Join(app, "src", "main.ts")
  writeFile(t, filepath.Join(root, "pnpm-workspace.yaml"), "packages: [app, 'packages/*']\n")
  writeFile(t, filepath.Join(app, "package.json"), `{"name":"app","devDependencies":{"@ttsc/lint":"*"}}`)
  writeFile(t, filepath.Join(api, "package.json"), `{"name":"api","devDependencies":{"@ttsc/lint":"*"}}`)
  writeFile(t, filepath.Join(app, "tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"lib":["ES2022"],"target":"ES2022","module":"ESNext","moduleResolution":"Bundler"},"include":["src"]}`)
  writeFile(t, filepath.Join(api, "tsconfig.json"), `{"include":["src"]}`)
  writeFile(t, main, "import { api } from \"../../packages/api/src/index\";\nexport const run = api;\n")
  writeFile(t, filepath.Join(app, "src", "local.ts"), "export const local = 1;\n")
  writeFile(t, filepath.Join(api, "src", "index.ts"), "export const api = 1;\n")
  rules := `{"rules":{"boundaries/element-types":["error",{"default":"allow","elements":[{"type":"src","pattern":"src/**"}],"rules":[{"from":"src","allow":"src"}]}]}}`
  writeFile(t, filepath.Join(app, "lint.config.json"), rules)
  writeFile(t, filepath.Join(api, "lint.config.json"), rules)

  args := []string{"--cwd", app, "--plugins-json", lintManifest(t), "--workspace-projects"}
  base, err := parseSubcommandFlagsWithIO("check-serve", args, nil, nil)
  if err != nil {
    t.Fatal(err)
  }
  state := workspaceCheckState()
  defer state.close()
  cold := func(step string, reply serveCheckResponse) {
    t.Helper()
    fresh := workspaceCheckState()
    defer fresh.close()
    want := fresh.run(base, false)
    if reply.Status != want.Status || reply.Stderr != want.Stderr {
      t.Fatalf("%s differs from a cold check\nresident: %s\ncold: %s", step, reply.Stderr, want.Stderr)
    }
  }
  loaded := state.run(base, false)
  cold("load", loaded)
  sibling := state.siblings[filepath.Join(api, "tsconfig.json")]
  if sibling == nil {
    t.Fatalf("api is no sibling (%d): %v\n%s", loaded.Status, state.siblings, loaded.Stderr)
  }
  hits := sibling.wholeHits.Load()
  walked := sibling.fileCache.observedRuns.Load()
  writeFile(t, main, "import { api } from \"../../packages/api/src/index\";\nexport const run = api;\nexport const body = 1;\n")
  cold("edit", state.run(base, state.apply(serveCheckRequest{Changed: []string{main}, Complete: true})))
  if sibling.wholeHits.Load() != hits+1 {
    t.Fatalf("the package was linted again: whole hits %d, want %d", sibling.wholeHits.Load(), hits+1)
  }
  if got := sibling.fileCache.observedRuns.Load(); got != walked {
    t.Fatalf("the package walked %d more files", got-walked)
  }
}
