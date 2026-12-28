package driver

import "testing"

// TestEmitGenerationChecksWhatAOneShotBuildChecks verifies when a resident
// build checks a generation before its plugins run.
//
// A one-shot build ends its report at the first stage that finds something, and
// its plugins then run over unresolved trees. A generation that checks anyway
// emits text the one-shot build does not.
//
//  1. Ask no Program and one loaded without ReadOnly, and require a refusal.
//  2. Build a generation of a clean project, and of one that differs in a syntax
//     error, a wrong option, a missing global type, noEmit or its plugin.
//  3. Require only the clean one checked.
//
// @evidence contracts/testing.md#behavioral-verification EmitGeneration builds real generations and reports the files it checked.
// @evidence contracts/testing.md#independent-expectations The stages are those of the compiler's own command line: options, syntax and globals come before semantics.
// @evidence contracts/testing.md#distinguishing-cases Each row changes one fact of the clean project.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over projects in memory. Nothing is written.
func TestEmitGenerationChecksWhatAOneShotBuildChecks(t *testing.T) {
  t.Parallel()
  if generation, err := (*Program)(nil).EmitGeneration(); err == nil || generation != nil {
    t.Errorf("no Program answered %v, %v", generation, err)
  }
  const library = `"lib":["es5"]`
  changing := []PluginEntry{{Name: "changing", Stage: "transform", Plugin: planProgramHook{}}}
  projecting := []PluginEntry{{Name: "projecting", Stage: "transform", Plugin: selectedProjection{}}}
  for _, row := range []struct {
    name, options, text string
    plugins             []PluginEntry
    keeps               bool
    checked             int
  }{
    {"a clean project", library, "export const value = 1;\n", changing, true, 1},
    {"no plugin", library, "export const value = 1;\n", []PluginEntry{}, true, 0},
    {"noEmit", library + `,"noEmit":true`, "export const value = 1;\n", changing, true, 0},
    {"a syntax error", library, "export const = 1;\n", changing, true, 0},
    {"a wrong option", library + `,"declarationMap":true`, "export const value = 1;\n", changing, true, 0},
    {"a missing global type", `"noLib":true`, "export const value = 1;\n", changing, true, 0},
    {"a source projection", library, "export const value = 1;\n", projecting, true, 0},
    {"a source projection beside an import call", library + `,"module":"esnext","moduleResolution":"bundler"`, "export const value = import(\"./index\");\n", projecting, true, 0},
    {"a Program that is not kept", library, "export const value = 1;\n", changing, false, 0},
  } {
    root := newMemoryProject(t)
    write := residentFixtureWriter(t, root)
    write("tsconfig.json", `{"compilerOptions":{"strict":true,"rootDir":"src","outDir":"dist","types":[],"skipDefaultLibCheck":true,`+row.options+`},"include":["src"]}`)
    write("src/index.ts", row.text)
    program, diagnostics, err := LoadProgram(root, "tsconfig.json", LoadProgramOptions{FS: residentDisk(root), LinkedPlugins: &row.plugins, ReadOnly: row.keeps})
    if err != nil || program == nil || len(diagnostics) != 0 {
      t.Fatalf("%s: load: %v %v", row.name, diagnostics, err)
    }
    generation, err := program.EmitGeneration()
    if (err == nil) != row.keeps || (generation != nil) != row.keeps {
      t.Errorf("%s: answered %v, %v", row.name, generation, err)
    }
    if checked := generation.CheckedFiles(); checked != row.checked {
      t.Errorf("%s: checked %d files, want %d", row.name, checked, row.checked)
    }
    if generation != nil {
      if err := generation.Close(); err != nil {
        t.Error(err)
      }
    }
    if err := program.Close(); err != nil {
      t.Error(err)
    }
  }
}
