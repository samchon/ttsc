package driver_test

import (
  "encoding/json"
  "fmt"
  "path/filepath"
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
//  4. Reject overlapping project ownership and project-wide mutation.
//
// @evidence contracts/testing.md#behavioral-verification The real driver compiles one graph and reads each output, including ordinary compiler artifacts. Registered factories validate their own config coordinates.
// @evidence contracts/testing.md#independent-expectations The authored zero and ordered numeric replacements determine the three JavaScript values. Alpha must see an unrestricted rewrite between its two project hooks. Declaration inference still uses the original zero.
// @evidence contracts/testing.md#distinguishing-cases The entry has an empty linked chain. The dependencies use the same implementation with different options and ordering. Replacing the tree with one named for another project preserves the original source's chain. Repeating a source in its scope preserves one chain. Overlapping scopes fail before emit, and a Program mutation registration is refused before load.
// @evidence contracts/testing.md#execution-ownership The driver native runner loads and emits a temporary project with test-scoped manifests and closes its one Program.
func TestWorkspaceFileTransformChains(t *testing.T) {
  resetLinkedPluginRegistry()
  defer resetLinkedPluginRegistry()
  root := t.TempDir()
  writeProjectFile(t, root, "tsconfig.json", `{
    "compilerOptions":{"module":"commonjs","target":"es2022","outDir":"dist","sourceMap":true,"declaration":true,"types":[]},
    "files":["app/index.ts"]
  }`)
  writeProjectFile(t, root, "app/index.ts", `export { value as alpha } from "../alpha/index";
export { value as beta } from "../beta/index";
export const value = 0;`)
  var entries []driver.PluginEntry
  var scopes []map[string]any
  var selection []int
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
        driver.RegisterPlugin(&numericRewritePlugin{from: "1", to: "3"})
        entries = append(entries, driver.PluginEntry{Name: "unrestricted-rewrite", Stage: "transform"})
        selection = append(selection, -1)
      }
      driver.RegisterPlugin(workspaceNumberTransform{directory, config})
      entries = append(entries, driver.PluginEntry{
        Name: "numeric-rewrite", Stage: "transform",
        Config: map[string]any{"from": rewrite[0], "to": rewrite[1]},
      })
      selection = append(selection, index)
    }
  }
  manifest, err := json.Marshal(entries)
  if err != nil {
    t.Fatal(err)
  }
  projects, err := json.Marshal(map[string]any{"projects": scopes, "entries": selection})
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
  diagnostics, err = program.EmitWithPluginTransformer(replaceTree, func(file shimtspath.RootedFilePath, text string, _ *shimcompiler.WriteFileData) error {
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
  projects, err = json.Marshal(map[string]any{"projects": scopes, "entries": selection})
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

  resetLinkedPluginRegistry()
  driver.RegisterPlugin(&stringRewriteProgramPlugin{from: "before", to: "after"})
  t.Setenv(driver.LinkedPluginsEnv, `[{"name":"program-rewrite","stage":"transform"}]`)
  writeProjectFile(t, root, "transform-projects.json", `{"entries":[-1]}`)
  if _, _, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{ForceEmit: true}); err == nil || !strings.Contains(err.Error(), "requires project-scoped execution") {
    t.Fatalf("a Program hook entered file-scoped execution: %v", err)
  }
}

type workspaceNumberTransform struct {
  cwd, tsconfig string
}

func (p workspaceNumberTransform) EmitTransform(context driver.PluginContext) (driver.PluginTransform, error) {
  if context.Cwd != p.cwd || context.Tsconfig != p.tsconfig {
    return nil, fmt.Errorf("unexpected plugin project %s %s", context.Cwd, context.Tsconfig)
  }
  return (&numericRewritePlugin{from: context.Entry.Config["from"].(string), to: context.Entry.Config["to"].(string)}).EmitTransform(context)
}
