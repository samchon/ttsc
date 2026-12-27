package compiler_test

import (
  "context"
  "runtime"
  "testing"
  "weak"

  innerast "github.com/microsoft/TypeScript/tsc/internal/ast"
  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentDiagnosticsRestKeepsEveryAnswer verifies that a host of several
// projects can release the checkers of one it does not check now.
//
// The checkers of every project would otherwise add up. A rest that lost a
// stored result would check the project again, and one that kept the old Program
// would release nothing.
//
//  1. Give the generations of one project to two states and rest only one.
//  2. After each rest, repeat the report from the new Program without a check.
//  3. After each edit, require the report and the number of checked files of the
//     state that never rested.
//  4. Drop the other owners and require that the checked Program is collected.
//
// @evidence contracts/testing.md#behavioral-verification Both states answer Diagnostics for real modules on an in-memory disk. A weak pointer shows whether the state still refers to the checked Program.
// @evidence contracts/testing.md#independent-expectations A string assigned to a number is one error. A rest changes no input, so a repeated report checks nothing. A state that never rests supplies the expected checks after an edit.
// @evidence contracts/testing.md#distinguishing-cases The edits introduce an error, change a declaration that another module reads and repair both. A state that knows no generation rests too.
// @evidence contracts/testing.md#execution-ownership This Go unit owns the project and both states. No process or watcher starts.
func TestResidentDiagnosticsRestKeepsEveryAnswer(t *testing.T) {
  ctx := context.Background()
  project := openResidentProject(t, []string{"--noEmit"}, `"strict":true`)
  var rested, kept ResidentDiagnostics
  texts := func(diagnostics []*innerast.Diagnostic) string {
    text := ""
    for _, diagnostic := range diagnostics {
      text += diagnostic.File().FileName().AsString() + ": " + diagnostic.String() + "\n"
    }
    return text
  }
  var checked weak.Pointer[Program]
  for index, edit := range []struct {
    file    string
    variant int
    errors  int
  }{
    {"src/other.ts", 0, 0},
    {"src/other.ts", 2, 1},
    {"src/value.ts", 2, 2},
    {"src/value.ts", 0, 1},
    {"src/other.ts", 1, 0},
  } {
    change := ResidentChange{Complete: true, Paths: []string{project.edit(edit.file, edit.variant)}}
    if index == 0 {
      change = ResidentChange{}
    }
    if result := project.host.Compile(change); result.Declined {
      t.Fatal("declined project")
    }
    program := project.program()
    want := kept.Diagnostics(ctx, program)
    got := rested.Diagnostics(ctx, program)
    if len(want) != edit.errors || texts(got) != texts(want) || rested.Checked() != kept.Checked() || kept.Checked() == 0 {
      t.Fatalf("edit %d: %d files checked for %q, want %d for %q", index, rested.Checked(), texts(got), kept.Checked(), texts(want))
    }
    checked = weak.Make(program)
    fresh := rested.Rest(program)
    if fresh == program {
      t.Fatalf("edit %d: rest returned the checked Program", index)
    }
    if again := rested.Diagnostics(ctx, fresh); texts(again) != texts(want) || rested.Checked() != 0 {
      t.Fatalf("edit %d: after a rest %d files were checked for %q", index, rested.Checked(), texts(again))
    }
  }

  // Only the rested state could still refer to the last checked Program.
  kept = ResidentDiagnostics{}
  project.host.Rest()
  runtime.GC()
  if checked.Value() != nil {
    t.Error("the checked Program survived its rest")
  }
  runtime.KeepAlive(&rested)

  var unknown ResidentDiagnostics
  if first := project.program(); unknown.Rest(first) == first {
    t.Error("a state without a generation kept the checked Program")
  }
}
