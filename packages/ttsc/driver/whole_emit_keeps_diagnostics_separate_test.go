package driver

import (
  "fmt"
  "path/filepath"
  "slices"
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// Verifies that repeated whole emits and checks keep both errors (#3517).
//
//  1. Run a whole emit before or after the first report in a fresh program.
//  2. Repeat through the other emit entries without any file requests.
//  3. Fix both sources and check that the new generation writes all scripts.
//  4. Request build information and check the first emit's entire report.
//
// @evidence contracts/testing.md#behavioral-verification Each public entry receives the same program. A real session advances its sources and the writer records every output.
// @evidence contracts/testing.md#independent-expectations The disposable type is missing and beta has a type mismatch. After replacing those modules three independent scripts remain.
// @evidence contracts/testing.md#distinguishing-cases Both orders expose a late global skipping the next semantic stage even without a file request. The edit detects errors carried to a new generation.
// @evidence contracts/testing.md#execution-ownership TestWholeEmitKeepsDiagnosticsSeparate runs in the driver package on in-memory files and closes every session.
func TestWholeEmitKeepsDiagnosticsSeparate(t *testing.T) {
  t.Run("build information", func(t *testing.T) {
    root, _, _, _ := fileEmitProject(t, true)
    session := openResidentSession(t, root, LoadProgramOptions{SingleThreaded: true})
    defer session.Close()
    var outputs []string
    _, got, err := session.Program().EmitAllRaw(func(name shimtspath.RootedFilePath, _ string, _ *shimcompiler.WriteFileData) error {
      outputs = append(outputs, filepath.Base(string(name)))
      return nil
    })
    if err != nil || !slices.Equal(outputs, []string{"state.tsbuildinfo"}) || !containsCode(got, 2318) || !containsCode(got, 2322) {
      t.Errorf("build information gate lost file errors: wrote %v and reported %v, %v", outputs, got, err)
    }
  })
  for _, incremental := range []bool{false, true} {
    for _, reportFirst := range []bool{false, true} {
      t.Run(fmt.Sprintf("incremental=%v/reportFirst=%v", incremental, reportFirst), func(t *testing.T) {
        root, alpha, beta, _ := fileEmitProject(t, false)
        session := openResidentSession(t, root, LoadProgramOptions{IncrementalDiagnostics: incremental, SingleThreaded: true})
        defer session.Close()
        program := session.Program()
        var outputs []string
        writer := func(name shimtspath.RootedFilePath, _ string, _ *shimcompiler.WriteFileData) error {
          outputs = append(outputs, filepath.Base(string(name)))
          return nil
        }
        both := func(label string, got []Diagnostic, err error) {
          t.Helper()
          if (err != nil) != (label == "plugin") || len(outputs) != 0 || !containsCode(got, 2318) || !containsCode(got, 2322) {
            t.Errorf("whole operation lost a diagnostic at %s: wrote %v and reported %v, %v", label, outputs, got, err)
          }
        }
        if reportFirst {
          both("initial report", program.Diagnostics(), nil)
        }
        _, got, err := program.EmitAllRaw(writer)
        both("raw", got, err)
        both("report after raw emit", program.Diagnostics(), nil)
        _, got, err = program.EmitFile(nil, nil, writer)
        both("nil target", got, err)
        got, err = program.EmitWithPluginTransformers(nil, writer)
        both("plugin", got, err)
        _, got, _, err = program.EmitIncremental(nil, writer)
        both("incremental", got, err)
        _, got, err = program.EmitAllRaw(writer)
        both("repeated raw", got, err)
        both("final report", program.Diagnostics(), nil)

        session.Apply(alpha, "export const alpha = 1;\n")
        session.Apply(beta, "export const beta: number = 2;\n")
        if got := program.Diagnostics(); len(got) != 0 {
          t.Fatalf("previous errors survived both edits: %v", got)
        }
        _, got, err = program.EmitAll(nil, writer)
        slices.Sort(outputs)
        if err != nil || len(got) != 0 || !slices.Equal(outputs, []string{"alpha.js", "beta.js", "gamma.js"}) {
          t.Errorf("after edits wrote %v and reported %v, %v", outputs, got, err)
        }
      })
    }
  }
}
