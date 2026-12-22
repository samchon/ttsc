//go:build !js || !wasm

package linthost

import (
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestCheckServeReobservesRetargetedWorkspaceAliases verifies that ownership
// follows a workspace alias without replacing the Program that imports its
// original target.
//
//  1. Import a physical package that the workspace includes through an alias.
//  2. Retarget the alias away and require consumer lint and a new observation.
//  3. Restore the alias on the same Program and require delegation again.
//
// @evidence contracts/testing.md#behavioral-verification A resident lint state checks real configs and a native directory link through its original, retargeted and restored states. Its reply supplies the observed alias the watcher needs for the next edit.
// @evidence contracts/testing.md#independent-expectations The initial project, other target and import path come from the fixture. Neither the Program nor the ownership scanner supplies expected paths.
// @evidence contracts/testing.md#distinguishing-cases Both targets contain a package manifest. Only the first supplies the imported source. The retargeted reply must neither delegate to the unrelated package nor stop observing the alias.
// @evidence contracts/testing.md#execution-ownership The Go lint test owns its fixtures and removes the link before the runner removes its temporary directories. It drives the resident state in process without starting a watch daemon.
func TestCheckServeReobservesRetargetedWorkspaceAliases(t *testing.T) {
  t.Setenv(pluginConfigDirEnv, "")
  root := realProjectPath(t.TempDir())
  app := filepath.Join(root, "app")
  members := realProjectPath(t.TempDir())
  first, other := filepath.Join(members, "first"), filepath.Join(members, "other")
  alias := filepath.Join(root, "packages", "dep")
  aliasConfig := filepath.Join(alias, "tsconfig.json")
  writeFile(t, filepath.Join(root, "pnpm-workspace.yaml"), "packages: [app, packages/*]\n")
  writeFile(t, filepath.Join(app, "tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"lib":["ES2022"]},"files":["src/main.ts"]}`)
  for _, directory := range []string{first, other} {
    writeFile(t, filepath.Join(directory, "package.json"), `{"name":"dep"}`)
    writeFile(t, filepath.Join(directory, "tsconfig.json"), `{"files":["src/index.ts"]}`)
    writeFile(t, filepath.Join(directory, "src", "index.ts"), "export var value = 1;\n")
  }
  imported, err := filepath.Rel(filepath.Join(app, "src"), filepath.Join(first, "src", "index"))
  if err != nil {
    t.Fatal(err)
  }
  writeFile(t, filepath.Join(app, "src", "main.ts"), `export { value } from "`+filepath.ToSlash(imported)+`";`)
  seedLintRules(t, app, map[string]string{"no-var": "error"})
  linkWorkspaceDirectory(t, alias, first)
  t.Cleanup(func() {
    if err := os.Remove(alias); err != nil && !os.IsNotExist(err) {
      t.Error(err)
    }
  })
  base, err := parseSubcommandFlagsWithIO("check-serve", []string{
    "--cwd", app, "--plugins-json", lintManifest(t), "--workspace-projects",
  }, nil, nil)
  if err != nil {
    t.Fatal(err)
  }
  state := workspaceCheckState()
  defer state.close()
  delegated := state.run(base, false)
  if delegated.Status != 0 || len(delegated.WorkspaceConfigs) != 0 ||
    !strings.HasPrefix(delegated.WorkspaceInputs[aliasConfig], "sha256:") ||
    delegated.WorkspaceInputs[alias] != "realpath:"+first {
    t.Fatalf("original alias: status=%d configs=%v configObs=%q target=%q\n%s", delegated.Status, delegated.WorkspaceConfigs, delegated.WorkspaceInputs[aliasConfig], delegated.WorkspaceInputs[alias], delegated.Stderr)
  }
  warm := state.program
  retarget := func(target string) serveCheckResponse {
    t.Helper()
    if err := os.Remove(alias); err != nil {
      t.Fatal(err)
    }
    linkWorkspaceDirectory(t, alias, target)
    request := serveCheckRequest{Changed: []string{alias}, External: []string{alias}}
    return state.run(base, state.apply(request))
  }
  reclaimed := retarget(other)
  if reclaimed.Status != 2 || !strings.Contains(reclaimed.Stderr, "[no-var]") ||
    len(reclaimed.WorkspaceConfigs) != 0 || reclaimed.WorkspaceInputs[alias] != "realpath:"+other ||
    state.program != warm {
    t.Fatalf("retargeted alias: status=%d configs=%v target=%q reused=%t\n%s", reclaimed.Status, reclaimed.WorkspaceConfigs, reclaimed.WorkspaceInputs[alias], reclaimed.Telemetry.Reused, reclaimed.Stderr)
  }
  restored := retarget(first)
  if restored.Status != 0 || len(restored.WorkspaceConfigs) != 0 ||
    !strings.HasPrefix(restored.WorkspaceInputs[aliasConfig], "sha256:") ||
    restored.WorkspaceInputs[alias] != "realpath:"+first || state.program != warm {
    t.Fatalf("restored alias: status=%d configs=%v target=%q reused=%t\n%s", restored.Status, restored.WorkspaceConfigs, restored.WorkspaceInputs[alias], restored.Telemetry.Reused, restored.Stderr)
  }
}
