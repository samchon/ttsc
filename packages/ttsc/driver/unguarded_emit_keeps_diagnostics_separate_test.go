package driver

import (
  "path/filepath"
  "slices"
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// Verifies that a checker used before a report cannot hide a type error (#3517).
//
//  1. Infer a generator's declaration without noEmitOnError and check the writes.
//  2. Ask for both errors after that emit with and without incremental checking.
//  3. Ask for both errors after a generation prepares a linked program hook.
//
// @evidence contracts/testing.md#behavioral-verification EmitAllRaw writes declarations and scripts. EmitGeneration separately resolves types before a linked hook. Both programs answer Diagnostics.
// @evidence contracts/testing.md#independent-expectations ES5 lacks IterableIterator for the inferred generator return. A string cannot initialize a number. With no gate both files must emit.
// @evidence contracts/testing.md#distinguishing-cases Neither prior operation reports semantic findings. An emit result alone cannot identify a checker whose globals now stop the semantic stage.
// @evidence contracts/testing.md#execution-ownership TestUnguardedEmitKeepsDiagnosticsSeparate runs on in-memory sessions in the driver package. The test closes each session and generation.
func TestUnguardedEmitKeepsDiagnosticsSeparate(t *testing.T) {
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", `{"compilerOptions":{"strict":true,"types":[],"lib":["es5"],"skipDefaultLibCheck":true,"target":"es2020","rootDir":"src","outDir":"dist","declaration":true},"include":["src"]}`)
  write("src/alpha.ts", "export function* walk() { yield 1; }\n")
  write("src/beta.ts", "export const beta: number = 'beta';\n")
  for _, entry := range []string{"plain", "resident", "linked"} {
    t.Run(entry, func(t *testing.T) {
      options := LoadProgramOptions{IncrementalDiagnostics: entry == "resident", SingleThreaded: true}
      if entry == "linked" {
        options.ReadOnly = true
        options.LinkedPlugins = &[]PluginEntry{{Name: "changing", Stage: "transform", Plugin: planProgramHook{}}}
      }
      session := openResidentSession(t, root, options)
      defer session.Close()
      program := session.Program()
      if entry == "linked" {
        generation, err := program.EmitGeneration()
        if err != nil {
          t.Fatal(err)
        }
        defer generation.Close()
        if generation.CheckedFiles() != 2 {
          t.Fatalf("linked preparation checked %d files, want 2", generation.CheckedFiles())
        }
        expectEmitErrors(t, "report after linked preparation", generation.Diagnostics())
        return
      }
      var outputs []string
      result, got, err := program.EmitAllRaw(func(name shimtspath.RootedFilePath, _ string, _ *shimcompiler.WriteFileData) error {
        outputs = append(outputs, filepath.Base(string(name)))
        return nil
      })
      slices.Sort(outputs)
      if err != nil || result == nil || result.EmitSkipped || len(got) != 0 || !slices.Equal(outputs, []string{"alpha.d.ts", "alpha.js", "beta.d.ts", "beta.js"}) {
        t.Errorf("unguarded emit wrote %v and reported %v, %v", outputs, got, err)
      }
      expectEmitErrors(t, "report after unguarded emit", program.Diagnostics())
    })
  }
}
