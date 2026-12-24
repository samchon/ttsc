package strip_test

import (
  "encoding/json"
  "path/filepath"
  "strings"
  "testing"

  shared "github.com/samchon/ttsc/packages/strip/test/internal/shared"
)

// TestCommandLoadsConfigFromFile verifies that transform strips by the policy
// its configuration source selects: the default without a file, the file
// configFile names, and the file discovered beside the tsconfig.
//
// Locks the loading path in loadStripConfigMap and its integration with
// ApplyProgram, so the configuration contract is observable from the command
// boundary. Each policy removes what the other keeps.
//
//  1. Create one project whose source holds a target of each policy.
//  2. Run transform with no file, with an explicit configFile and with a
//     discovered strip.config.json.
//  3. Assert each run removes its own targets and retains the other statements.
//
// @evidence contracts/testing.md#behavioral-verification Without a file transform removes debugger and console.log and retains console.warn. An explicit configFile and a discovered strip.config.json holding calls:[console.warn],statements:[] remove only console.warn. Every run retains console.info("keep") and export const value = "ok" in successful JSON output.
// @evidence contracts/testing.md#independent-expectations The documented default targets and the authored JSON name disjoint statements, so literal absent and present output gives an independent option oracle.
// @evidence contracts/testing.md#distinguishing-cases One source serves three configuration sources. A policy that ignored its file keeps console.warn and drops debugger; one that lost the default does the opposite. The explicit file has a name discovery does not know, so discovery cannot supply it.
// @evidence contracts/testing.md#execution-ownership Unit entry TestCommandLoadsConfigFromFile is discovered in test/unit by `go test ./packages/strip/...`, the root `test:go` command. It dispatches through utility.RunCommandWithIO, the same entry the standalone sidecar's main delegates to, with invocation-owned buffers and a t.TempDir fixture; no producer binary or child process is built or started. The real compiler-plus-installed-package connection is owned by the strip scenes of tests/test-e2e.
func TestCommandLoadsConfigFromFile(t *testing.T) {
  const policy = `{"calls":["console.warn"],"statements":[]}`
  for _, scenario := range []struct {
    label    string
    file     string
    explicit bool
    removed  []string
    retained []string
  }{
    {label: "default", removed: []string{"debugger", "console.log"}, retained: []string{`console.warn("custom")`}},
    {label: "explicit", file: "policy.json", explicit: true, removed: []string{"console.warn"}, retained: []string{"debugger", `console.log("drop")`}},
    {label: "discovered", file: "strip.config.json", removed: []string{"console.warn"}, retained: []string{"debugger", `console.log("drop")`}},
  } {
    t.Run(scenario.label, func(t *testing.T) {
      root := seedStripProject(t, false)
      source := filepath.Join(root, "src", "main.ts")
      shared.WriteFile(t, source, readFile(t, source)+"console.warn(\"custom\");\nconsole.info(\"keep\");\n")
      config := map[string]any{"transform": "@ttsc/strip"}
      if scenario.file != "" {
        shared.WriteFile(t, filepath.Join(root, scenario.file), policy)
      }
      if scenario.explicit {
        config["configFile"] = scenario.file
      }
      manifest := shared.MustJSON(t, []map[string]any{{
        "name":   "@ttsc/strip",
        "stage":  "transform",
        "config": config,
      }})
      code, stdout, stderr := runPlugin(t, "transform",
        "--cwd="+root,
        "--tsconfig="+filepath.Join(root, "tsconfig.json"),
        "--plugins-json="+manifest,
      )
      if code != 0 || stderr != "" {
        t.Fatalf("transform mismatch: code=%d stdout=%q stderr=%q", code, stdout, stderr)
      }
      var result transformResult
      if err := json.Unmarshal([]byte(strings.TrimSpace(stdout)), &result); err != nil {
        t.Fatalf("transform output is not JSON: %v\n%s", err, stdout)
      }
      main := result.TypeScript["src/main.ts"]
      for _, text := range scenario.removed {
        if strings.Contains(main, text) {
          t.Errorf("%s not stripped:\n%s", text, main)
        }
      }
      for _, text := range append(scenario.retained, `console.info("keep")`, `export const value = "ok"`) {
        if !strings.Contains(main, text) {
          t.Errorf("%s missing from output:\n%s", text, main)
        }
      }
    })
  }
}
