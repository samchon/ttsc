//go:build !js || !wasm

package linthost

import (
  "bytes"
  "encoding/json"
  "os"
  "path/filepath"
  "testing"
)

// TestCheckDelegatesLinkedWorkspaceLint verifies the native check's workspace
// project report and consumer lint filtering over actual resolved imports.
//
//  1. Create a workspace with two package configs and an implementation import.
//  2. Request check observations and workspace delegation.
//  3. Assert one owning config and no consumer lint diagnostic.
//
// @evidence contracts/testing.md#behavioral-verification The native check returns the independently authored sibling config and no no-var report for its source.
// @evidence contracts/testing.md#independent-expectations The workspace patterns and exact config path in the fixture define the expected owner; the call's output cannot establish its own expected value.
// @evidence contracts/testing.md#distinguishing-cases The consumer's tsconfig lists only its source, and the sibling's source is an implicit implementation import; installed and explicitly selected sources have separate coverage.
// @evidence contracts/testing.md#execution-ownership The Go unit invokes RunCheckWithIO directly with authored native fixtures and reads its actual observation artifact; no plugin build or child compiler runs.
func TestCheckDelegatesLinkedWorkspaceLint(t *testing.T) {
  t.Setenv(pluginConfigDirEnv, "")
  root := t.TempDir()
  app := filepath.Join(root, "app")
  sibling := filepath.Join(root, "packages", "api")
  config := filepath.Join(sibling, "tsconfig.json")
  report := filepath.Join(root, "check.json")
  writeFile(t, filepath.Join(root, "pnpm-workspace.yaml"), "packages: [app, packages/*]\n")
  writeFile(t, filepath.Join(app, "tsconfig.json"), `{"compilerOptions":{"strict":true},"files":["src/main.ts"]}`)
  writeFile(t, filepath.Join(app, "src", "main.ts"), `export { value } from "../../packages/api/src/index";`)
  writeFile(t, filepath.Join(sibling, "package.json"), `{"name":"api"}`)
  writeFile(t, config, `{"files":["src/index.ts"]}`)
  writeFile(t, filepath.Join(sibling, "src", "index.ts"), `export var value = 1;`)
  seedLintRules(t, app, map[string]string{"no-var": "error"})
  var stdout, stderr bytes.Buffer
  status := RunCheckWithIO([]string{
    "--cwd", app, "--plugins-json", lintManifest(t), "--workspace-projects",
    "--check-observations-json", report,
  }, &stdout, &stderr)
  if status != 0 || stderr.Len() != 0 {
    t.Fatalf("check status %d: %s", status, stderr.String())
  }
  contents, err := os.ReadFile(report)
  if err != nil {
    t.Fatal(err)
  }
  var result struct {
    WorkspaceConfigs []string `json:"workspaceConfigs"`
  }
  if err := json.Unmarshal(contents, &result); err != nil {
    t.Fatal(err)
  }
  if len(result.WorkspaceConfigs) != 1 || result.WorkspaceConfigs[0] != realProjectPath(config) {
    t.Fatalf("workspace configs %v, want %s", result.WorkspaceConfigs, config)
  }
}
