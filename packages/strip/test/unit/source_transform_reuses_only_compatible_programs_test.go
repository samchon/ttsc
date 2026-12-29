package strip_test

import (
  "path/filepath"
  "slices"
  "strings"
  "testing"

  shimprinter "github.com/microsoft/typescript-go/shim/printer"

  "github.com/samchon/ttsc/packages/strip/test/internal/shared"
  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestSourceTransformReusesOnlyCompatiblePrograms verifies immutable strip output.
//
// Two owners can remove opposite statements from one checked tree. The
// projection must match the ordinary printer even for embedded statements and
// for statements an earlier projection copied.
//
// 1. Compare text and maps with fresh in-place transforms for four policies. One removes only debugger statements, and one removes nothing.
// 2. Chain both policies, so that the second reads the first one's copies.
// 3. Change a plugin input and require fresh output from the same Program.
// 4. Change a dependency, resolution, root membership and project reference, and require new Programs that stay lendable.
//
// @evidence contracts/testing.md#behavioral-verification The native Program pointer, source text, source map and plugin inputs expose compiler reuse and per-owner output independently.
// @evidence contracts/testing.md#independent-expectations Ordinary in-place strip supplies the text and map oracle. For each policy one literal must stay and one must be absent, and main.ts must be declared complete in both modes.
// @evidence contracts/testing.md#distinguishing-cases Different policies share one graph. In the chain the first policy empties a callback inside a statement the second removes; a projection that asks that copied statement for its parent leaves a semicolon the ordinary transform does not. Dependency bytes, a newly preferred module and additional roots invalidate the graph.
// @evidence contracts/testing.md#execution-ownership The strip Go unit suite loads the registered plugin and compiler in-process over its private project, whose sources need only the ES5 library. The chain registers that same plugin value once more, behind the manifests of every other case. Each load has a new invocation snapshot.
func TestSourceTransformReusesOnlyCompatiblePrograms(t *testing.T) {
  const config = `{"compilerOptions":{"types":[],"lib":["ES5"],"skipLibCheck":true,"target":"ES2022"},"files":["console.d.ts","main.ts"]}`
  root := shared.SeedProject(t, map[string]string{
    "a.json":         config,
    "b.json":         config,
    "a.strip.json":   `{"calls":["console.log"]}`,
    "b.strip.json":   `{"calls":["console.warn"]}`,
    "c.strip.json":   `{"statements":["debugger"]}`,
    "d.strip.json":   `{"calls":[],"statements":[]}`,
    "console.d.ts":   "declare const console: { log(value: unknown): void; warn(value: unknown): void };\n",
    "value/index.ts": "export const value = 1;\n",
    "main.ts":        "import { value } from './value';\nconsole.log(value);\nif (value) console.warn(value);\nconsole.warn(() => { console.log(value); });\ndebugger;\nexport { value };\n",
  })
  t.Setenv("TTSC_PLUGIN_CONFIG_DIR", "")
  snapshot := filepath.Join(t.TempDir(), "snapshot.json")
  t.Setenv("TTSC_COMPILATION_SNAPSHOT", snapshot)
  plugins := registeredPlugins()
  if len(plugins) == 0 {
    t.Fatal("strip is not registered")
  }
  driver.RegisterPlugin(plugins[0])
  load := func(owner string, policies []string, resident bool, lender *driver.Program) (*driver.Program, string, string) {
    t.Helper()
    shared.WriteFile(t, snapshot, `{"version":1,"id":"unit","reads":{},"files":{},"directories":{},"entries":{},"realpaths":{},"stats":{}}`)
    entries := []map[string]any{}
    for _, policy := range policies {
      entries = append(entries, map[string]any{
        "name": "@ttsc/strip", "stage": "transform",
        "config": map[string]any{"transform": "@ttsc/strip", "configFile": policy},
      })
    }
    t.Setenv(driver.LinkedPluginsEnv, shared.MustJSON(t, entries))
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
    inputs := []string{}
    for _, input := range prog.PluginHostInputs() {
      inputs = append(inputs, filepath.Base(input))
    }
    if !slices.Equal(inputs, policies) {
      t.Fatalf("wrong owner inputs: got %v, want %v", inputs, policies)
    }
    if complete := prog.TransformDependenciesFor(root).Complete; !slices.Contains(complete, "main.ts") {
      t.Fatalf("strip with resident=%v declared only %v complete", resident, complete)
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
  check := func(owner string, policies []string, keep, gone string, reuse bool) {
    t.Helper()
    current, text, sourceMap := load(owner, policies, true, prior)
    if (prior != nil && current.TSProgram == prior.TSProgram) != reuse {
      t.Fatalf("owner %s: expected Program reuse %v", owner, reuse)
    }
    _, fresh, freshMap := load(owner, policies, false, nil)
    if !strings.Contains(text, keep) || strings.Contains(text, gone) || text != fresh || len(sourceMap) == 0 || sourceMap != freshMap {
      t.Fatalf("owner %s: got %q %s, fresh %q %s", owner, text, sourceMap, fresh, freshMap)
    }
    if err := current.ReleaseContentMappers(); err != nil {
      t.Fatal(err)
    }
    prior = current
  }
  a, b := []string{"a.strip.json"}, []string{"b.strip.json"}
  check("a", a, "console.warn", "console.log", false)
  check("b", b, "console.log", "console.warn", true)
  check("b", []string{"c.strip.json"}, "console.log", "debugger", true)
  check("b", []string{"d.strip.json"}, "debugger", "use strict", true)
  check("b", []string{"a.strip.json", "b.strip.json"}, "export { value }", "console.", true)
  shared.WriteFile(t, filepath.Join(root, "b.strip.json"), `{"calls":["console.log"]}`)
  check("b", b, "console.warn", "console.log", true)
  shared.WriteFile(t, filepath.Join(root, "value/index.ts"), "export const value = 2;\n")
  check("a", a, "console.warn", "console.log", false)
  shared.WriteFile(t, filepath.Join(root, "value.ts"), "export const value = 3;\n")
  check("b", b, "console.warn", "console.log", false)
  shared.WriteFile(t, filepath.Join(root, "extra.ts"), "export const extra = 0;\n")
  shared.WriteFile(t, filepath.Join(root, "extra.json"), `{"compilerOptions":{"composite":true,"lib":["ES5"]},"files":["extra.ts"]}`)
  shared.WriteFile(t, filepath.Join(root, "a.json"), strings.Replace(config, `"main.ts"`, `"main.ts","value.ts"`, 1))
  check("a", a, "console.warn", "console.log", false)
  shared.WriteFile(t, filepath.Join(root, "b.json"), strings.TrimSuffix(config, "}")+`,"references":[{"path":"./extra.json"}]}`)
  check("b", b, "console.warn", "console.log", false)
  if !prior.CanLend() {
    t.Fatal("a referenced project left the clean projection")
  }
}
