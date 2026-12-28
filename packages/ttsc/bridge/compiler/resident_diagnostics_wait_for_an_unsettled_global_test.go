package compiler_test

import (
  "slices"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentDiagnosticsWaitForAnUnsettledGlobal verifies the generation after
// a query that a syntax error stopped while a global had changed.
//
// Nobody compared that global yet, so a declaration computed now would describe
// what no importer was checked against. A compile has no such generation,
// because its emit settles the changes behind a syntax error. A query of the
// diagnostics alone leaves them.
//
//  1. Check a global number and its reader.
//  2. Add a syntax error to a module, beside a new type of the global or alone,
//     and require the syntax error of an unsettled generation.
//  3. Repair the module and edit another one. Require the reader's error where
//     the global changed, and an old declaration of the edited module only
//     where it did not.
//
// @evidence contracts/testing.md#behavioral-verification ResidentDiagnostics advances over three generations of a Program that upstream loads, and the former file record is read.
// @evidence contracts/testing.md#independent-expectations The reader assigns the global to a number, so its error follows from the authored type. The first record of a file is the hash of its text.
// @evidence contracts/testing.md#distinguishing-cases Both rows stop at the same syntax error and edit the same module. They differ in the global alone.
// @evidence contracts/testing.md#execution-ownership Go unit over the resident fixture's disk in memory; it starts no process.
func TestResidentDiagnosticsWaitForAnUnsettledGlobal(t *testing.T) {
  const mismatch, expression = 2322, 1109
  for _, row := range []struct {
    name    string
    changes bool
    found   []int32
  }{
    {"a new type of the global", true, []int32{mismatch}},
    {"the same global", false, nil},
  } {
    t.Run(row.name, func(t *testing.T) {
      p := openResidentProject(t, []string{"--noEmit"}, `"strict":true,"declaration":false`)
      p.edit("src/globals.d.ts", 0)
      p.edit("src/uses.ts", 0)
      var state ResidentDiagnostics
      query := func(step string, change ResidentChange, want []int32) {
        t.Helper()
        p.compile(step, change)
        var codes []int32
        for _, diagnostic := range state.Diagnostics(t.Context(), p.program()) {
          codes = append(codes, diagnostic.Code())
        }
        if !slices.Equal(codes, want) {
          t.Fatalf("%s: found %v, want %v", step, codes, want)
        }
      }
      query("first", ResidentChange{}, nil)

      paths := []string{p.edit("src/value.ts", 3)}
      if row.changes {
        paths = append(paths, p.edit("src/globals.d.ts", 1))
      }
      query("syntax error", ResidentChange{Complete: true, Paths: paths}, []int32{expression})
      if state.Settled() {
        t.Fatal("the syntax error did not stop the query")
      }

      other := p.edit("src/other.ts", 1)
      old := HeldFileInfo(&state, other)
      if old == nil || old.Signature() != old.Version() {
        t.Fatal("expected the text version of the edited module")
      }
      query("repair", ResidentChange{Complete: true, Paths: []string{p.edit("src/value.ts", 0), other}}, row.found)
      if compared := old.Signature() != old.Version(); compared == row.changes {
        t.Errorf("the old declaration was computed: %v", compared)
      }
    })
  }
}
