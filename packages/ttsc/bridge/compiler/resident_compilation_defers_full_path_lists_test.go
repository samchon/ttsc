package compiler_test

import (
  "context"
  "slices"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationDefersFullPathLists verifies that a full comparison
// can answer a count without keeping a second list of the program (#3172).
//
//  1. Ask only for the count after checking the whole project.
//  2. Read the ordered paths twice. Require one backing array for both reads.
//  3. Make a sparse edit and a syntax error. Neither may reuse the full list.
//  4. Disable checking and require no paths.
//
// @evidence contracts/testing.md#behavioral-verification Diagnostics checks a resident project. Capacity exposes storage before the first call to CheckedPaths.
// @evidence contracts/testing.md#independent-expectations The loaded sources define the complete list. A body edit reaches just its source. A syntax error stops semantic checking.
// @evidence contracts/testing.md#distinguishing-cases Full and sparse checks have different consumers. Two queries distinguish delayed construction from repeated copying.
// @evidence contracts/testing.md#execution-ownership The Go unit owns the project and each successive state. No command or external filesystem runs.
func TestResidentCompilationDefersFullPathLists(t *testing.T) {
  project := openResidentProject(t, []string{"--noEmit"}, `"strict":true`)
  ctx := context.Background()
  var state ResidentDiagnostics
  check := func(change ResidentChange) int {
    t.Helper()
    if result := project.host.Compile(change); result.Declined {
      t.Fatal("declined project")
    }
    return len(state.Diagnostics(ctx, project.program()))
  }
  if check(ResidentChange{}) != 0 || !state.CheckedWholeProgram() {
    t.Fatal("expected a clean full check")
  }
  files := project.program().GetSourceFiles()
  if len(files) == 0 || state.Checked() != len(files) {
    t.Fatalf("checked %d of %d files", state.Checked(), len(files))
  }
  if n := RetainedCheckedPaths(&state); n != 0 {
    t.Errorf("full count retained %d path slots before the first query", n)
  }
  paths := state.CheckedPaths()
  if len(paths) != len(files) || &paths[0] != &state.CheckedPaths()[0] {
    t.Fatal("full queries did not share the complete list")
  }
  for index, file := range files {
    if paths[index] != file.PathKey() {
      t.Fatalf("wrong key at %d", index)
    }
  }
  saved := slices.Clone(paths)
  edit := func(variant int) int {
    return check(ResidentChange{Complete: true, Paths: []string{project.edit("src/value.ts", variant)}})
  }
  if edit(1) != 0 || state.Checked() != 1 || state.CheckedWholeProgram() || len(state.CheckedPaths()) != 1 {
    t.Fatalf("unexpected sparse check: %v", state.CheckedPaths())
  }
  if edit(3) == 0 || state.Checked() != 0 || state.CheckedPaths() != nil || !slices.Equal(saved, paths) {
    t.Fatal("a stopped query exposed paths or changed the first list")
  }
  project = openResidentProject(t, []string{"--noEmit", "--noCheck"}, `"strict":true`)
  state = ResidentDiagnostics{}
  if check(ResidentChange{}) != 0 || state.Checked() != 0 || state.CheckedPaths() != nil {
    t.Fatal("noCheck exposed semantic paths")
  }
}
