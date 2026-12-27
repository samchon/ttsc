package compiler_test

import (
  "context"
  "fmt"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationKeepsInitialOutputs verifies that settling the first
// snapshot does not queue all files a second time (samchon/ttsc#3089).
//
//  1. Compile two projects and check their first outputs and next edit.
//  2. Compare allocations before and after collecting paths (#3166).
//  3. Stop a first query at a syntax error. Require a full check on repair.
//
// @evidence contracts/testing.md#behavioral-verification A real comparison runs on each initial snapshot. The unit inspects emitted files and diagnostics.
// @evidence contracts/testing.md#independent-expectations The snapshot has already queued every output. A larger project needs no further per-file allocations to settle it.
// @evidence contracts/testing.md#distinguishing-cases Successful and interrupted initial queries take different paths to their first full check.
// @evidence contracts/testing.md#execution-ownership The Go unit owns both in-memory projects and measures allocations without timing a command.
func TestResidentCompilationKeepsInitialOutputs(t *testing.T) {
  measure := func(count int) (float64, float64) {
    project := openResidentProject(t, nil, `"strict":true`)
    for i := range count {
      project.disk.write(fmt.Sprintf("/project/src/m%d.ts", i), "export const n = 1;\n")
    }
    result := project.host.Compile(ResidentChange{})
    if result.Declined || result.Status != 0 || result.Checked != len(result.ProgramFiles) {
      t.Fatalf("initial check: %+v", result)
    }
    for i := range count {
      for _, ext := range []string{".js", ".d.ts"} {
        name := fmt.Sprintf("/project/dist/m%d%s", i, ext)
        if project.disk.files[name].text == "" {
          t.Fatalf("missing first output %s", name)
        }
      }
    }
    measureComparison := func(collect bool) float64 {
      compare := FirstComparison(project.program(), collect)
      return testing.AllocsPerRun(10, func() {
        if !compare() {
          t.Fatalf("incorrect first comparison or path order, collect=%v", collect)
        }
      })
    }
    initial, collected := measureComparison(false), measureComparison(true)
    var state ResidentDiagnostics
    state.Diagnostics(context.Background(), project.program())
    result = project.host.Compile(ResidentChange{Complete: true, Paths: []string{project.edit("src/value.ts", 1)}})
    if result.Declined || result.Status != 0 || result.Checked != 1 {
      t.Fatalf("body edit: %+v", result)
    }
    state.Diagnostics(context.Background(), project.program())
    if paths := state.CheckedPaths(); len(paths) != 1 || cap(paths) >= len(project.program().GetSourceFiles()) {
      t.Fatalf("sparse check recorded %d paths with capacity %d", len(paths), cap(paths))
    }
    return initial, collected
  }
  small, smallPaths := measure(1)
  large, largePaths := measure(256)
  t.Logf("first comparison allocations: %g and %g", small, large)
  if large > small {
    t.Errorf("first comparison allocations grew from %g to %g", small, large)
  }
  t.Logf("comparison with checked paths: %g and %g", smallPaths, largePaths)
  if largePaths > smallPaths {
    t.Errorf("checked path allocations grew from %g to %g", smallPaths, largePaths)
  }

  project := openResidentProject(t, []string{"--noEmit"}, `"strict":true`)
  project.edit("src/value.ts", 3)
  if result := project.host.Compile(ResidentChange{}); result.Declined || result.Status == 0 {
    t.Fatalf("syntax error: %+v", result)
  }
  var state ResidentDiagnostics
  ctx := context.Background()
  if found := state.Diagnostics(ctx, project.program()); len(found) == 0 || state.Settled() {
    t.Fatalf("expected an unsettled syntax error, got %v", found)
  }
  if result := project.host.Compile(ResidentChange{Complete: true, Paths: []string{project.edit("src/value.ts", 2)}}); result.Declined {
    t.Fatal("declined repair")
  }
  found := state.Diagnostics(ctx, project.program())
  if len(found) != 1 || found[0].Code() != 2322 || !state.CheckedWholeProgram() || state.Checked() != len(project.program().GetSourceFiles()) {
    t.Errorf("after repair: %v, checked %v", found, state.CheckedPaths())
  }
}
