package driver

import (
  "errors"
  "path/filepath"
  "strings"
  "testing"

  "github.com/microsoft/typescript-go/shim/ast"
  "github.com/microsoft/typescript-go/shim/vfs"
)

// Verifies the 0.41.2 plugin queries across partial and full checks (#3503).
//
//  1. Assign the released method types and ask about an unobserved Program.
//  2. Select no files and then the same erroneous source twice.
//  3. Query the project and repeat both selections around the cached answer.
//  4. Check that an empty selection still returns a recorded driver failure.
//
// @evidence contracts/testing.md#behavioral-verification Uses the driver and compiler through the released method types on a two-file project.
// @evidence contracts/testing.md#independent-expectations Both assignments violate their number annotations. Selecting a.ts can report only its own TS2322.
// @evidence contracts/testing.md#distinguishing-cases Nil, empty and repeated selections surround the cached full report. A mapper failure survives an empty selection.
// @evidence contracts/testing.md#execution-ownership The in-process Session owns a private memory filesystem and closes on return.
func TestReleasedProgramQueries(t *testing.T) {
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", memoryConfig)
  path := write("src/a.ts", "export const a: number = false;")
  write("src/b.ts", "export const b: number = 'bad';")
  session := newIncrementalSession(t, root)
  defer session.Close()
  program := session.Program()
  var replay interface{ InputsAreCurrent(vfs.FS) bool } = &Program{}
  if replay.InputsAreCurrent(residentDisk(root)) {
    t.Fatal("reused a program without observations")
  }
  var queries interface {
    DiagnosticsForFiles([]*ast.SourceFile) []Diagnostic
  } = program
  file := program.SourceFile(path)
  if file == nil {
    t.Fatal("missing a.ts")
  }
  for range 2 {
    if got := queries.DiagnosticsForFiles([]*ast.SourceFile{}); len(got) != 0 {
      t.Fatalf("empty selection returned %v", got)
    }
    got := queries.DiagnosticsForFiles([]*ast.SourceFile{file, file})
    if len(got) != 1 || got[0].Code != 2322 || filepath.Base(got[0].File) != "a.ts" {
      t.Fatalf("selected a.ts twice, got %v", got)
    }
    got = queries.DiagnosticsForFiles(nil)
    if len(got) != 2 || got[0].Code != 2322 || got[1].Code != 2322 || filepath.Base(got[1].File) != "b.ts" {
      t.Fatalf("whole project returned %v", got)
    }
  }
  program.mapperDependencyError = errors.New("refused mapper input")
  if got := queries.DiagnosticsForFiles([]*ast.SourceFile{}); len(got) != 1 || !strings.Contains(got[0].Message, "refused mapper input") {
    t.Fatalf("empty selection lost the failure: %v", got)
  }
}
