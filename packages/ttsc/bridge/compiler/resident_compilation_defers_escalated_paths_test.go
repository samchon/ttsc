package compiler_test

import (
  "context"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationDefersEscalatedPaths verifies that escalation from
// a sparse pass shares the deferred full-list contract (#3172).
//
//  1. Check a clean project. Start the next pass at its last source.
//  2. Withdraw a locationless diagnostic and inspect the retained paths.
//  3. Ask for every path twice and check source order and backing storage.
//
// @evidence contracts/testing.md#behavioral-verification A real snapshot loses the earlier results through the production escalation path.
// @evidence contracts/testing.md#independent-expectations The program defines source order. Knowing the count requires no path array.
// @evidence contracts/testing.md#distinguishing-cases Appending the unchecked files puts the last file first. Rebuilding the list per call changes the slice address.
// @evidence contracts/testing.md#execution-ownership A private compiler and an in-memory disk supply the program for this Go unit.
func TestResidentCompilationDefersEscalatedPaths(t *testing.T) {
  project := openResidentProject(t, []string{"--noEmit"}, `"strict":true`)
  if result := project.host.Compile(ResidentChange{}); result.Declined || result.Status != 0 {
    t.Fatalf("initial compile: %+v", result)
  }
  program := project.program()
  var state ResidentDiagnostics
  state.Diagnostics(context.Background(), program)
  CheckEscalation(t, &state, program)
  if n := RetainedCheckedPaths(&state); n != 0 {
    t.Errorf("escalation retained %d path slots", n)
  }
  files, paths := program.GetSourceFiles(), state.CheckedPaths()
  if len(paths) != len(files) || &paths[0] != &state.CheckedPaths()[0] {
    t.Fatal("full path requests did not share storage")
  }
  for i, file := range files {
    if paths[i] != file.PathKey() {
      t.Errorf("path %d = %s, want %s", i, paths[i], file.PathKey())
    }
  }
}
