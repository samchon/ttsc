package compiler_test

import (
  "context"
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationRestoresWithoutWriteMarks checks a diagnostic
// client's first transition from a saved declaration error (#3436).
//
//  1. Record a declaration error in the compiler's build information.
//  2. Load the same files for script output with declarations disabled.
//  3. Restore a diagnostic client and inspect its state before checking.
//  4. Inspect the state again after checking and after a repeated query.
//
// @evidence contracts/testing.md#behavioral-verification A real incremental command writes its document. A separate diagnostic client reads it and exposes its held references before and after checking.
// @evidence contracts/testing.md#independent-expectations A private field blocks declarations alone. A diagnostic client never writes source outputs and needs no comparison set, even when the command could write scripts.
// @evidence contracts/testing.md#distinguishing-cases The restored error makes the transition schedule script work before semantic checking. A second query distinguishes early allocation from a short-lived reference.
// @evidence contracts/testing.md#execution-ownership Both projects and the restored state belong to this in-memory Go unit.
func TestResidentCompilationRestoresWithoutWriteMarks(t *testing.T) {
  const options = `"strict":true,"incremental":true`
  previous := openResidentProject(t, nil, options)
  previous.edit("src/other.ts", 3)
  if failed := previous.compile("private field", ResidentChange{}); !strings.Contains(failed.Output, "TS4094") {
    t.Fatalf("missing declaration error: %+v", failed)
  }
  name := previous.buildInformation()
  data := previous.disk.files[name].text
  if !strings.Contains(data, "emitDiagnosticsPerFile") {
    t.Fatal("build information omitted the declaration error")
  }
  current := openResidentProject(t, nil, options+`,"declaration":false`)
  current.edit("src/other.ts", 3)
  if result := current.compile("scripts", ResidentChange{}); result.Status != 0 {
    t.Fatal(result.Output)
  }
  program := current.program()
  var client ResidentDiagnostics
  if !client.LoadBuildInfo(program.CommandLine(), program.Host(), name, []byte(data)) {
    t.Fatal("could not restore the declaration error")
  }
  check := func(stage string) {
    t.Helper()
    if _, held := HoldsWriteComparisons(current.host, &client); held {
      t.Errorf("diagnostic client retained write comparisons %s", stage)
    }
  }
  before := 0
  client.BeforeQuery = func() {
    before++
    check("before checking")
  }
  for _, stage := range []string{"after restore", "on repeat"} {
    if reports := client.Diagnostics(context.Background(), program); len(reports) != 0 {
      t.Errorf("%s: unexpected diagnostics: %v", stage, reports)
    }
    check(stage)
  }
  if before != 2 || client.Checked() != 0 {
    t.Errorf("callbacks=%d repeated checks=%d", before, client.Checked())
  }
}
