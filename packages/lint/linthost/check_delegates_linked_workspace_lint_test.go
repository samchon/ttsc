//go:build !js || !wasm

package linthost

import (
  "bytes"
  "crypto/sha256"
  "encoding/hex"
  "encoding/json"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestCheckDelegatesLinkedWorkspaceLint verifies which project owns an
// implicit TypeScript source when a native check requests workspace projects.
//
//  1. Create packages with distinct configs and one implementation import.
//  2. Check with a workspace manifest and a consumer-specific lint rule.
//  3. Assert the delegated config or the consumer's lint diagnostic.
//
// @evidence contracts/testing.md#behavioral-verification The real check reports the expected package config and filters its source, or retains a no-var diagnostic under the consumer config. Its observations also hash the workspace manifest it consulted.
// @evidence contracts/testing.md#independent-expectations Each case authors its workspace manifest, import, config and expectation independently of the check's resolution output.
// @evidence contracts/testing.md#distinguishing-cases Ordinary, explicitly named hidden, escaped literal, and injected packages in a custom store delegate. A backslash cannot replace a pattern separator. Wildcard-hidden, ignored, malformed-manifest and same-package alternate-config cases retain consumer lint.
// @evidence contracts/testing.md#execution-ownership Each subtest invokes RunCheckWithIO directly and reads its own observation file. The launcher and child checks are covered at the E2E boundary.
func TestCheckDelegatesLinkedWorkspaceLint(t *testing.T) {
  t.Setenv(pluginConfigDirEnv, "")
  for _, test := range []struct {
    name, directory, manifest string
    alternate, delegate       bool
  }{
    {"ordinary", "packages/api", "packages: [app, packages/*]\n", false, true},
    {"wildcard-hidden", "packages/.hidden", "packages: [app, packages/**]\n", false, false},
    {"explicit-hidden", "packages/.hidden", "packages: [app, '**/{.hidden,api}']\n", false, true},
    {"escaped-literal", "packages/api[local]", "packages: [app, 'packages/api\\[local\\]']\n", false, true},
    {"backslash-separator", "packages/api", "packages: [app, 'packages\\api']\n", false, false},
    {"external-store", "packages/api", "packages: [app, packages/*]\n", false, true},
    {"ignored-directory", "bower_components/api", "packages: [app, '**']\n", false, false},
    {"alternate-config", "packages/api", "packages: [packages/*]\n", true, false},
    {"malformed-manifest", "packages/api", "packages: [\n", false, false},
  } {
    t.Run(test.name, func(t *testing.T) {
      root := t.TempDir()
      app := filepath.Join(root, "app")
      sibling := filepath.Join(root, test.directory)
      siblingConfig := filepath.Join(sibling, "tsconfig.json")
      configName := "tsconfig.json"
      if test.alternate {
        app = sibling
        configName = "tsconfig.build.json"
      }
      appConfig := filepath.Join(app, configName)
      report := filepath.Join(root, "check.json")
      writeFile(t, filepath.Join(root, "pnpm-workspace.yaml"), test.manifest)
      writeFile(t, filepath.Join(root, "package.json"), `{"name":"workspace-root"}`)
      writeFile(t, filepath.Join(root, "tsconfig.json"), `{"files":["app/src/main.ts"]}`)
      writeFile(t, appConfig, `{"compilerOptions":{"strict":true},"files":["src/main.ts"]}`)
      authored := filepath.Join(sibling, "src", "index.ts")
      writeFile(t, authored, `export var value = 1;`)
      selected := authored
      if test.name == "external-store" {
        injected := "virtual-store/copy/node_modules/api"
        selected = filepath.Join(root, injected, "src", "index.ts")
        if err := os.MkdirAll(filepath.Dir(selected), 0755); err != nil {
          t.Fatal(err)
        }
        if err := os.Link(authored, selected); err != nil {
          t.Fatal(err)
        }
        writeFile(t, filepath.Join(root, "node_modules", ".modules.yaml"),
          "layoutVersion: 5\nvirtualStoreDir: ../virtual-store\ninjectedDeps:\n  packages/api: ["+injected+"]\n")
      }
      source, err := filepath.Rel(filepath.Join(app, "src"), strings.TrimSuffix(selected, ".ts"))
      if err != nil {
        t.Fatal(err)
      }
      source = filepath.ToSlash(source)
      if test.alternate {
        source = "./" + source
      }
      writeFile(t, filepath.Join(app, "src", "main.ts"), `export { value } from "`+source+`";`)
      writeFile(t, filepath.Join(sibling, "package.json"), `{"name":"api"}`)
      writeFile(t, siblingConfig, `{"files":["src/index.ts"]}`)
      seedLintRules(t, app, map[string]string{"no-var": "error"})
      var stdout, stderr bytes.Buffer
      status := RunCheckWithIO([]string{
        "--cwd", app, "--tsconfig", appConfig, "--plugins-json", lintManifest(t),
        "--workspace-projects", "--check-observations-json", report,
      }, &stdout, &stderr)
      contents, err := os.ReadFile(report)
      if err != nil {
        t.Fatalf("check status %d, report: %v\n%s", status, err, stderr.String())
      }
      var result struct {
        WorkspaceConfigs []string          `json:"workspaceConfigs"`
        WorkspaceOwner   string            `json:"workspaceOwner"`
        WorkspaceInputs  map[string]string `json:"workspaceInputs"`
      }
      if err := json.Unmarshal(contents, &result); err != nil {
        t.Fatal(err)
      }
      // Every case consults the manifest, including the malformed one.
      digest := sha256.Sum256([]byte(test.manifest))
      if observed := workspaceInputObservation(result.WorkspaceInputs, filepath.Join(root, "pnpm-workspace.yaml")); observed != "sha256:"+hex.EncodeToString(digest[:]) {
        t.Fatalf("manifest observation %q in %v", observed, result.WorkspaceInputs)
      }
      if test.delegate {
        expected := filepath.Join(realProjectPath(sibling), "tsconfig.json")
        if status != 0 || stderr.Len() != 0 || len(result.WorkspaceConfigs) != 1 || result.WorkspaceConfigs[0] != expected {
          t.Fatalf("check status %d, workspace configs %v, want %s\n%s", status, result.WorkspaceConfigs, expected, stderr.String())
        }
        if owner := filepath.Join(realProjectPath(root), "tsconfig.json"); result.WorkspaceOwner != owner {
          t.Fatalf("workspace owner %q, want %q", result.WorkspaceOwner, owner)
        }
      } else if status != 2 || len(result.WorkspaceConfigs) != 0 || !strings.Contains(stderr.String(), "[no-var]") {
        t.Fatalf("check status %d, workspace configs %v, want consumer no-var\n%s", status, result.WorkspaceConfigs, stderr.String())
      }
    })
  }
}
