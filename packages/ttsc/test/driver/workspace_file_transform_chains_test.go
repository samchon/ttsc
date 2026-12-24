package driver_test

import (
  "encoding/json"
  "errors"
  "fmt"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimparser "github.com/microsoft/typescript-go/shim/parser"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

const workspaceTransformProjectsEnv = "TTSC_LINKED_TRANSFORM_PROJECTS"

// TestWorkspaceFileTransformChains verifies project-specific transform chains
// over the entry and two dependencies in one Program.
//
//  1. Load one CommonJS graph with source maps and declarations enabled.
//  2. Assign different rewrites, then replace a dependency's source tree.
//  3. Check JavaScript, maps and declarations for each file.
//  4. Check divergent sibling options/files, overlapping/unknown sources, and whole-Program hooks.
//
// @evidence contracts/testing.md#behavioral-verification The real driver compiles one graph and reads each output, including ordinary compiler artifacts. Registered factories validate their own config coordinates.
// @evidence contracts/testing.md#independent-expectations The authored zero and ordered numeric replacements determine the three JavaScript values. Alpha must see an unrestricted rewrite between its two project hooks. Declaration inference still uses the original zero.
// @evidence contracts/testing.md#distinguishing-cases One registration serves different configured positions across projects. The entry keeps the host prefix. Replacing a tree preserves its original source's chain. A duplicate source within one scope is accepted. An absent registration fails before load. Overlapping scopes and unclassified dependencies fail before any write, then explicitly unowned sources take the default chain. Divergent sibling module/target/references and unimported sibling roots still run the sibling's own transform chain under the invoking project's compiler options. A sibling whole-Program hook falls back to the default chain, and a default or unrestricted Program hook keeps the whole Program on the project path.
// @evidence contracts/testing.md#execution-ownership The driver native runner loads and emits a temporary project with test-scoped manifests and closes its one Program.
func TestWorkspaceFileTransformChains(t *testing.T) {
  runAlone(t)
  resetLinkedPluginRegistry()
  defer resetLinkedPluginRegistry()
  root := t.TempDir()
  writeProjectFile(t, root, "tsconfig.json", `{
    "compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"module":"commonjs","target":"es2022","outDir":"dist","sourceMap":true,"declaration":true,"types":[]},
    "files":["app/index.ts"]
  }`)
  writeProjectFile(t, root, "app/index.ts", `export { value as alpha } from "../alpha/index";
export { value as beta } from "../beta/index";
export const value = 0;`)
  var entries []driver.PluginEntry
  var scopes []map[string]any
  var selection []int
  var registrations []int
  driver.RegisterPlugin(workspaceNumberTransform{})
  driver.RegisterPlugin(&numericRewritePlugin{from: "1", to: "3"})
  for index, project := range []struct{ name, intermediate, finalInput, result string }{
    {"alpha", "1", "3", "8"},
    {"beta", "2", "2", "9"},
  } {
    directory := filepath.Join(root, project.name)
    config := filepath.Join(directory, "tsconfig.json")
    writeProjectFile(t, root, project.name+"/index.ts", "export const value = 0;\n")
    writeProjectFile(t, root, project.name+"/tsconfig.json", `{"extends":"../tsconfig.json","files":["index.ts"]}`)
    source := filepath.Join(directory, "index.ts")
    scopes = append(scopes, map[string]any{"cwd": directory, "tsconfig": config, "sources": []string{source, source}})
    for pass, rewrite := range [][2]string{{"0", project.intermediate}, {project.finalInput, project.result}} {
      if index == 0 && pass == 1 {
        entries = append(entries, driver.PluginEntry{Name: "unrestricted-rewrite", Stage: "transform"})
        selection = append(selection, -1)
        registrations = append(registrations, 1)
      }
      entries = append(entries, driver.PluginEntry{
        Name: "numeric-rewrite", Stage: "transform",
        Config: map[string]any{"from": rewrite[0], "to": rewrite[1], "cwd": directory, "tsconfig": config},
      })
      selection = append(selection, index)
      registrations = append(registrations, 0)
    }
  }
  manifest, err := json.Marshal(entries)
  if err != nil {
    t.Fatal(err)
  }
  transformPlan := map[string]any{"projects": scopes, "entries": selection, "registrations": registrations}
  projects, err := json.Marshal(transformPlan)
  if err != nil {
    t.Fatal(err)
  }
  t.Setenv(driver.LinkedPluginsEnv, string(manifest))
  writeProjectFile(t, root, "transform-projects.json", string(projects))
  t.Setenv(workspaceTransformProjectsEnv, filepath.Join(root, "transform-projects.json"))
  program, diagnostics, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{ForceEmit: true})
  if err != nil || len(diagnostics) != 0 || program == nil {
    t.Fatalf("load: diagnostics=%v err=%v", diagnostics, err)
  }
  defer program.Close()
  outputs := map[string]string{}
  replaceTree := func(_ *shimprinter.EmitContext, file *shimast.SourceFile) *shimast.SourceFile {
    if filepath.Base(filepath.Dir(string(file.FileName()))) != "alpha" {
      return file
    }
    options := file.ParseOptions()
    options.FileName = shimtspath.ToRootedFilePath(filepath.Join(root, "beta", "index.ts"), program.TSProgram.GetCurrentDirectory())
    return shimparser.ParseSourceFile(options, file.Text(), file.ScriptKind)
  }
  diagnostics, err = program.EmitWithPluginTransformers([]driver.PluginTransform{nil, replaceTree, nil}, func(file shimtspath.RootedFilePath, text string, _ *shimcompiler.WriteFileData) error {
    relative, err := filepath.Rel(filepath.Join(root, "dist"), string(file))
    if err != nil {
      return err
    }
    outputs[filepath.ToSlash(relative)] = text
    return nil
  })
  if err != nil || len(diagnostics) != 0 {
    t.Fatalf("emit: diagnostics=%v err=%v", diagnostics, err)
  }
  for _, expect := range []struct{ name, value string }{{"app", "0"}, {"alpha", "8"}, {"beta", "9"}} {
    key := expect.name + "/index"
    if !strings.Contains(outputs[key+".js"], "exports.value = "+expect.value+";") ||
      !strings.Contains(outputs[key+".js.map"], `"sources"`) ||
      !strings.Contains(outputs[key+".d.ts"], "export declare const value = 0;") {
      t.Fatalf("%s: js=%q map=%q declarations=%q", key, outputs[key+".js"], outputs[key+".js.map"], outputs[key+".d.ts"])
    }
  }

  scopes[1]["sources"] = []string{filepath.Join(root, "alpha", "index.ts")}
  projects, err = json.Marshal(transformPlan)
  if err != nil {
    t.Fatal(err)
  }
  writeProjectFile(t, root, "transform-projects.json", string(projects))
  overlapping, diagnostics, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{ForceEmit: true})
  if err != nil || len(diagnostics) != 0 || overlapping == nil {
    t.Fatalf("load overlapping scopes: diagnostics=%v err=%v", diagnostics, err)
  }
  defer overlapping.Close()
  writes := 0
  _, err = overlapping.EmitLinkedTransforms(func(shimtspath.RootedFilePath, string, *shimcompiler.WriteFileData) error {
    writes++
    return nil
  })
  if err == nil || !strings.Contains(err.Error(), "belongs to multiple file transform projects") || writes != 0 {
    t.Fatalf("overlapping scopes: writes=%d err=%v", writes, err)
  }

  registrations[0] = 2
  projects, err = json.Marshal(transformPlan)
  if err != nil {
    t.Fatal(err)
  }
  writeProjectFile(t, root, "transform-projects.json", string(projects))
  if _, _, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{ForceEmit: true}); err == nil || !strings.Contains(err.Error(), "entry 0") {
    t.Fatalf("an unregistered position entered file-scoped execution: %v", err)
  }

  registrations[0] = 0
  app := filepath.Join(root, "app")
  defaultPlan := map[string]any{
    "projects": []map[string]any{{"cwd": root, "tsconfig": filepath.Join(root, "tsconfig.json"), "sources": []string{}}},
    "entries":  []int{0},
    "default":  0,
    "unowned":  []string{filepath.Join(app, "index.ts")},
  }
  // The default project keeps the Program's own context.
  t.Setenv(driver.LinkedPluginsEnv, `[{"name":"numeric-rewrite","stage":"transform","config":{"from":"0","to":"5","cwd":`+quoteJSON(t, root)+`,"tsconfig":"tsconfig.json"}}]`)
  emitDefault := func() (map[string]string, error) {
    projects, err := json.Marshal(defaultPlan)
    if err != nil {
      t.Fatal(err)
    }
    writeProjectFile(t, root, "transform-projects.json", string(projects))
    program, diagnostics, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{ForceEmit: true})
    if err != nil || len(diagnostics) != 0 || program == nil {
      t.Fatalf("load default plan: diagnostics=%v err=%v", diagnostics, err)
    }
    defer program.Close()
    written := map[string]string{}
    _, err = program.EmitLinkedTransforms(func(file shimtspath.RootedFilePath, text string, _ *shimcompiler.WriteFileData) error {
      written[filepath.ToSlash(string(file))] = text
      return nil
    })
    return written, err
  }
  if written, err := emitDefault(); !errors.Is(err, driver.ErrLinkedTransformPlanIncomplete) || len(written) != 0 {
    t.Fatalf("unclassified dependencies were emitted: written=%d err=%v", len(written), err)
  }
  defaultPlan["unowned"] = []string{filepath.Join(app, "index.ts"), filepath.Join(root, "alpha", "index.ts"), filepath.Join(root, "beta", "index.ts")}
  written, err := emitDefault()
  if err != nil {
    t.Fatal(err)
  }
  for _, name := range []string{"app", "alpha", "beta"} {
    if !strings.Contains(written[filepath.ToSlash(filepath.Join(root, "dist", name, "index.js"))], "exports.value = 5;") {
      t.Fatalf("%s left the default chain: %v", name, written)
    }
  }

  // Match the launcher's default + owner plan. An owner with no configured
  // transforms must suppress the entry's transform on its own source.
  defaultPlan["projects"] = append(defaultPlan["projects"].([]map[string]any), scopes[0])
  defaultPlan["unowned"] = []string{filepath.Join(app, "index.ts"), filepath.Join(root, "beta", "index.ts")}
  assertAlpha := func(expected string) {
    t.Helper()
    written, err := emitDefault()
    output := written[filepath.ToSlash(filepath.Join(root, "dist", "alpha", "index.js"))]
    if err != nil || !strings.Contains(output, "exports.value = "+expected+";") {
      t.Fatalf("alpha expected %s: output=%q err=%v", expected, output, err)
    }
  }
  assertAlpha("0")
  // Only the invoking project's tsconfig governs compiler options and Program
  // membership; sibling configs contribute only their plugin chains.
  writeProjectFile(t, root, "alpha/ambient.d.ts", "declare const ambient: string;")
  writeProjectFile(t, root, "alpha/unused.ts", "export const unused = 1;\n")
  writeProjectFile(t, root, "alpha/tsconfig.json", `{"extends":"../tsconfig.json","files":["index.ts","ambient.d.ts","unused.ts"]}`)
  assertAlpha("0")
  writeProjectFile(t, root, "alpha/tsconfig.json", `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"module":"esnext","target":"es2017","strict":true,"types":[]},"files":["index.ts","unused.ts"]}`)
  assertAlpha("0")

  // A sibling with divergent module/target/unimported files still runs its own
  // transform chain on the consumer's ONE Program (emitting under consumer CJS).
  defaultPlan["entries"] = []int{0, 1}
  defaultPlan["registrations"] = []int{0, 0}
  t.Setenv(driver.LinkedPluginsEnv, `[`+
    `{"name":"numeric-rewrite","stage":"transform","config":{"from":"0","to":"5","cwd":`+quoteJSON(t, root)+`,"tsconfig":"tsconfig.json"}},`+
    `{"name":"numeric-rewrite","stage":"transform","config":{"from":"0","to":"7","cwd":`+quoteJSON(t, filepath.Join(root, "alpha"))+`,"tsconfig":`+quoteJSON(t, filepath.Join(root, "alpha", "tsconfig.json"))+`}}`+
    `]`)
  assertAlpha("7")
  delete(defaultPlan, "registrations")
  defaultPlan["entries"] = []int{0}
  t.Setenv(driver.LinkedPluginsEnv, `[{"name":"numeric-rewrite","stage":"transform","config":{"from":"0","to":"5","cwd":`+quoteJSON(t, root)+`,"tsconfig":"tsconfig.json"}}]`)

  // A sibling whose entry implements ProgramPlugin stays off and takes the
  // default chain instead of applying whole-Program mutations from a sibling.
  driver.RegisterPlugin(&stringRewriteProgramPlugin{from: "0", to: "6"})
  defaultPlan["entries"] = []int{0, 1}
  defaultPlan["registrations"] = []int{0, 2}
  t.Setenv(driver.LinkedPluginsEnv, `[`+
    `{"name":"numeric-rewrite","stage":"transform","config":{"from":"0","to":"5","cwd":`+quoteJSON(t, root)+`,"tsconfig":"tsconfig.json"}},`+
    `{"name":"program-rewrite","stage":"transform"}`+
    `]`)
  assertAlpha("5")

  resetLinkedPluginRegistry()
  probe := &workspaceCheckingTransform{stringRewriteProgramPlugin: stringRewriteProgramPlugin{from: "before", to: "after"}}
  driver.RegisterPlugin(probe)
  writeProjectFile(t, root, "app/index.ts", `export const value = "before";`)
  t.Setenv(driver.LinkedPluginsEnv, `[{"name":"program-rewrite","stage":"transform"}]`)
  writeProjectFile(t, root, "transform-projects.json", `{"entries":[-1]}`)
  whole, diagnostics, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{ForceEmit: true})
  if err != nil || len(diagnostics) != 0 || whole == nil {
    t.Fatalf("a Program hook left the project path: diagnostics=%v err=%v", diagnostics, err)
  }
  defer whole.Close()
  for _, file := range []string{"first", "second"} {
    probe.input = file
    if err := whole.CheckLinkedPlugins(); err != nil {
      t.Fatal(err)
    }
  }
  observed := whole.PluginHostInputs()
  if len(observed) != 2 || !slices.Contains(observed, filepath.Join(root, "preamble")) || !slices.Contains(observed, filepath.Join(root, "second")) {
    t.Fatalf("resident host inputs retained a superseded check or lost the preamble: %v", observed)
  }
  var output string
  if _, err := whole.EmitLinkedTransforms(func(file shimtspath.RootedFilePath, text string, _ *shimcompiler.WriteFileData) error {
    if strings.HasSuffix(string(file), "app/index.js") {
      output = text
    }
    return nil
  }); err != nil || !strings.Contains(output, `"after"`) {
    t.Fatalf("project-wide Program hook: output=%q err=%v", output, err)
  }
}

type workspaceCheckingTransform struct {
  stringRewriteProgramPlugin
  input string
}

func (probe *workspaceCheckingTransform) SourcePreamble(ctx driver.PluginContext) (string, error) {
  ctx.ReportHostInput("preamble")
  return "", nil
}

func (probe *workspaceCheckingTransform) CheckProgram(_ *driver.Program, ctx driver.PluginContext) error {
  ctx.ReportHostInput(probe.input)
  return nil
}

func quoteJSON(t *testing.T, value string) string {
  t.Helper()
  data, err := json.Marshal(value)
  if err != nil {
    t.Fatal(err)
  }
  return string(data)
}

type workspaceNumberTransform struct{}

func (workspaceNumberTransform) EmitTransform(context driver.PluginContext) (driver.PluginTransform, error) {
  if filepath.Clean(context.Cwd) != filepath.Clean(context.Entry.Config["cwd"].(string)) || context.Tsconfig != context.Entry.Config["tsconfig"] {
    return nil, fmt.Errorf("unexpected plugin project %s %s", context.Cwd, context.Tsconfig)
  }
  return (&numericRewritePlugin{from: context.Entry.Config["from"].(string), to: context.Entry.Config["to"].(string)}).EmitTransform(context)
}
