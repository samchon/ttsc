package compiler_test

import (
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationRestartsSemanticDiagnostics verifies that a full
// restart discards both clean and failing results and permits reuse (#3422).
//
//  1. Check a project whose reader assigns a string to a number.
//  2. Restart its snapshot and inspect the empty cache, signatures and outputs.
//  3. Check the unchanged project twice. Only the first check must visit every file.
//  4. Repair the provider and check only it and its reader.
//
// @evidence contracts/testing.md#behavioral-verification The resident command checks the same project before and after the snapshot restart.
// @evidence contracts/testing.md#independent-expectations The reader requires a number. A fresh compiler verifies each report and emitted file. A cleared cache has no reusable result.
// @evidence contracts/testing.md#distinguishing-cases The first check after restart must rebuild every result. A repeat must reuse all of them. The repair leaves unrelated results intact.
// @evidence contracts/testing.md#execution-ownership This Go unit uses the in-memory project and runs both compilers in process.
func TestResidentCompilationRestartsSemanticDiagnostics(t *testing.T) {
  project := openResidentProject(t, nil, `"strict":true`)
  project.edit("src/value.ts", 2)
  first := project.compile("first", ResidentChange{})
  if first.Status == 0 || !strings.Contains(first.Output, "TS2322") {
    t.Fatalf("expected a reader error: %s", first.Output)
  }
  CheckSemanticRestart(t, project.host)
  for _, want := range []int{len(first.ProgramFiles), 0} {
    result := project.compile("unchanged", ResidentChange{Complete: true})
    if result.Loaded || result.Checked != want || result.Output != first.Output {
      t.Fatalf("expected the same error after checking %d files: %+v", want, result)
    }
  }
  repaired := project.compile("repair", ResidentChange{Complete: true, Paths: []string{project.edit("src/value.ts", 0)}})
  if repaired.Status != 0 || repaired.Checked != 2 {
    t.Fatalf("repair: %+v", repaired)
  }
}
