package strip_test

import (
  "path/filepath"
  "strings"
  "testing"

  shimprinter "github.com/microsoft/typescript-go/shim/printer"

  "github.com/samchon/ttsc/packages/strip/test/internal/shared"
  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestSourceTransformReusesOnlyCompatiblePrograms verifies immutable strip output.
//
// Two owners can remove opposite statements from one checked tree. The
// projection must match the ordinary printer even for embedded statements.
//
// 1. Compare text and maps with fresh in-place transforms for two policies.
// 2. Change a plugin input and require fresh output from the same Program.
// 3. Change a dependency, resolution and root membership and require new Programs.
// 4. Add a project reference and verify the ordinary mutating path takes over.
//
// @evidence contracts/testing.md#behavioral-verification The native Program pointer, source text, source map and plugin inputs expose compiler reuse and per-owner output independently.
// @evidence contracts/testing.md#independent-expectations Ordinary in-place strip supplies the text and map oracle. Literal calls verify that each policy removes only its own statements.
// @evidence contracts/testing.md#distinguishing-cases Different policies share one graph. Dependency bytes, a newly preferred module and additional roots invalidate it.
// @evidence contracts/testing.md#execution-ownership The strip Go unit suite loads the registered plugin and compiler in-process over its private project. Each load has a new invocation snapshot.
func TestSourceTransformReusesOnlyCompatiblePrograms(t *testing.T) {
  const config = `{"compilerOptions":{"types":[],"target":"ES2022"},"files":["main.ts"]}`
  root := shared.SeedProject(t, map[string]string{
    "a.json":         config,
    "b.json":         config,
    "a.strip.json":   `{"calls":["console.log"]}`,
    "b.strip.json":   `{"calls":["console.warn"]}`,
    "value/index.ts": "export const value = 1;\n",
    "main.ts":        "import { value } from './value';\nconsole.log(value);\nif (value) console.warn(value);\nexport { value };\n",
  })
  t.Setenv("TTSC_PLUGIN_CONFIG_DIR", "")
  snapshot := filepath.Join(t.TempDir(), "snapshot.json")
  t.Setenv("TTSC_COMPILATION_SNAPSHOT", snapshot)
  load := func(owner string, resident bool, lender *driver.Program) (*driver.Program, string, string) {
    t.Helper()
    shared.WriteFile(t, snapshot, `{"version":1,"id":"unit","reads":{},"files":{},"directories":{},"entries":{},"realpaths":{},"stats":{}}`)
    policy := owner + ".strip.json"
    t.Setenv(driver.LinkedPluginsEnv, shared.MustJSON(t, []map[string]any{{
      "name": "@ttsc/strip", "stage": "transform",
      "config": map[string]any{"transform": "@ttsc/strip", "configFile": policy},
    }}))
    prog, diagnostics, err := driver.LoadProgram(root, filepath.Join(root, owner+".json"), driver.LoadProgramOptions{
      SourceOutput: resident, IncrementalDiagnostics: resident, LendFrom: lender,
    })
    if err != nil || len(diagnostics) != 0 || prog == nil {
      t.Fatalf("load %s: %v %v", owner, diagnostics, err)
    }
    t.Cleanup(func() { _ = prog.Close() })
    if problems := prog.Diagnostics(); len(problems) != 0 {
      t.Fatalf("check %s: %v", owner, problems)
    }
    if resident {
      graph := driver.NewTransformGraph(prog, root)
      if len(graph.Configs) != 1 || graph.Configs[0] != owner+".json" || graph.InputHashes[owner+".json"] == nil || graph.InputHashes["main.ts"] == nil {
        t.Fatalf("missing current owner evidence for %s: configs=%v failures=%v", owner, graph.Configs, graph.InputProofFailures)
      }
    }
    if err := prog.ApplyLinkedPlugins(); err != nil {
      t.Fatal(err)
    }
    if inputs := prog.PluginHostInputs(); len(inputs) != 1 || filepath.Base(inputs[0]) != policy {
      t.Fatalf("wrong owner inputs: %v", inputs)
    }
    if err := prog.PublishCompilationSnapshot(); err != nil {
      t.Fatal(err)
    }
    for _, file := range prog.SourceFiles() {
      if filepath.Base(string(file.FileName())) == "main.ts" {
        text, sourceMap := shimprinter.EmitSourceFileWithSourceMap(shimprinter.PrinterOptions{InlineSources: true}, shimprinter.PrintHandlers{}, nil, file)
        return prog, text, sourceMap
      }
    }
    t.Fatal("missing main.ts")
    return nil, "", ""
  }
  var prior *driver.Program
  check := func(owner, keep string, reuse bool) {
    t.Helper()
    current, text, sourceMap := load(owner, true, prior)
    if (prior != nil && current.TSProgram == prior.TSProgram) != reuse {
      t.Fatalf("owner %s: expected Program reuse %v", owner, reuse)
    }
    _, fresh, freshMap := load(owner, false, nil)
    if !strings.Contains(text, keep) || text != fresh || len(sourceMap) == 0 || sourceMap != freshMap {
      t.Fatalf("owner %s: got %q %s, fresh %q %s", owner, text, sourceMap, fresh, freshMap)
    }
    if err := current.ReleaseContentMappers(); err != nil {
      t.Fatal(err)
    }
    prior = current
  }
  check("a", "console.warn", false)
  check("b", "console.log", true)
  shared.WriteFile(t, filepath.Join(root, "b.strip.json"), `{"calls":["console.log"]}`)
  check("b", "console.warn", true)
  shared.WriteFile(t, filepath.Join(root, "value/index.ts"), "export const value = 2;\n")
  check("a", "console.warn", false)
  shared.WriteFile(t, filepath.Join(root, "value.ts"), "export const value = 3;\n")
  check("b", "console.warn", false)
  shared.WriteFile(t, filepath.Join(root, "a.json"), strings.Replace(config, `"main.ts"`, `"main.ts","value.ts"`, 1))
  check("a", "console.warn", false)
  shared.WriteFile(t, filepath.Join(root, "extra.ts"), "export const extra = 0;\n")
  shared.WriteFile(t, filepath.Join(root, "extra.json"), `{"compilerOptions":{"composite":true},"files":["extra.ts"]}`)
  shared.WriteFile(t, filepath.Join(root, "b.json"), strings.TrimSuffix(config, "}")+`,"references":[{"path":"./extra.json"}]}`)
  check("b", "console.warn", false)
  if prior.CanLend() {
    t.Fatal("the ordinary transform for a referenced project lent its rewritten trees")
  }
}
