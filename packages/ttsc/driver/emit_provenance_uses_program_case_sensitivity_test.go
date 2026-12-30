package driver

import (
  "path/filepath"
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// TestEmitProvenanceUsesProgramCaseSensitivity verifies that
// NewEmitProvenanceRecorder applies the Program's filesystem case sensitivity
// rather than runtime.GOOS when deciding whether a JSON output file is a
// tracked project marker (package.json, tsconfig.json, jsconfig.json).
//
//  1. Load two in-memory Programs with identical source files: one on a
//     case-sensitive memoryFS (folds=false) and one on a case-insensitive
//     memoryFS (folds=true).
//  2. Emit an uppercase "PACKAGE.JSON" through each Program's provenance
//     recorder writer.
//  3. Require the case-sensitive Program NOT to track "PACKAGE.JSON", and the
//     case-insensitive Program TO track it.
//
// @evidence contracts/testing.md#behavioral-verification Exercises Program.NewEmitProvenanceRecorder on real loaded Programs backed by case-sensitive and case-insensitive memoryFS instances.
// @evidence contracts/testing.md#independent-expectations Expected marker inclusion follows the Program's own CaseSensitivity policy independently of runtime.GOOS.
// @evidence contracts/testing.md#distinguishing-cases Runs both folds=false and folds=true in the same test so an OS-hardcoded check fails on every operating system.
// @evidence contracts/testing.md#execution-ownership In-package Go unit test using memoryFS with no subprocesses or OS disk writes.
func TestEmitProvenanceUsesProgramCaseSensitivity(t *testing.T) {
  t.Parallel()
  runCase := func(t *testing.T, folds bool) map[string][]string {
    t.Helper()
    root := newMemoryProject(t)
    memoryDisk(root).folds = folds
    write := residentFixtureWriter(t, root)
    write("tsconfig.json", `{"compilerOptions":{"strict":true,"outDir":"dist","types":[],"lib":["es5"],"skipDefaultLibCheck":true},"include":["src"]}`)
    write("src/index.ts", "export const value = 1;\n")

    prog, _, err := LoadProgram(root, filepath.Join(root, "tsconfig.json"), LoadProgramOptions{
      FS:        residentDisk(root),
      ForceEmit: true,
    })
    if err != nil {
      t.Fatal(err)
    }
    defer prog.Close()

    writer, snapshot, err := prog.NewEmitProvenanceRecorder(func(shimtspath.RootedFilePath, string, *shimcompiler.WriteFileData) error {
      return nil
    })
    if err != nil {
      t.Fatal(err)
    }
    markerPath := shimtspath.ToRootedFilePath(filepath.Join(root, "dist", "PACKAGE.JSON"), prog.TSProgram.GetCurrentDirectory())
    if err := writer(markerPath, `{"type":"module"}`, nil); err != nil {
      t.Fatal(err)
    }
    return snapshot()
  }

  sensitive := runCase(t, false)
  if len(sensitive) != 0 {
    t.Fatalf("case-sensitive Program wrongly tracked PACKAGE.JSON as project marker: %v", sensitive)
  }

  insensitive := runCase(t, true)
  if len(insensitive) != 1 {
    t.Fatalf("case-insensitive Program failed to track PACKAGE.JSON as project marker: %v", insensitive)
  }
}
