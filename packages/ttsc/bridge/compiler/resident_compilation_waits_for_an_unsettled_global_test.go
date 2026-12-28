package compiler_test

import (
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationWaitsForAnUnsettledGlobal verifies a reload that
// follows a compile which a syntax error stopped after a global had changed.
//
// Nobody compared that global yet, so a declaration computed now would describe
// what no importer was checked against.
//
//  1. Compile a global number and its reader.
//  2. Turn the global into a string beside a syntax error, and require the
//     syntax error alone.
//  3. Repair the syntax and edit an unrelated source through a reload. Require
//     the reader's error, and no old declaration of the unrelated source.
//
// @evidence contracts/testing.md#behavioral-verification The resident compile carries its state over a compile that stopped, and the former file record is read.
// @evidence contracts/testing.md#independent-expectations Every answer is compared with a new tsc over the same disk.
// @evidence contracts/testing.md#distinguishing-cases The reader's error exists only through the global edited one compile earlier.
// @evidence contracts/testing.md#execution-ownership Go unit over the resident fixture's disk in memory; it starts no process.
func TestResidentCompilationWaitsForAnUnsettledGlobal(t *testing.T) {
  p := openResidentProject(t, []string{"--noEmit"}, `"strict":true,"declaration":false`)
  p.edit("src/globals.d.ts", 0)
  p.edit("src/uses.ts", 0)
  if first := p.compile("first", ResidentChange{}); first.Status != 0 {
    t.Fatalf("unexpected errors: %q", first.Output)
  }
  stopped := p.compile("syntax error", ResidentChange{Complete: true, Paths: []string{p.edit("src/globals.d.ts", 1), p.edit("src/value.ts", 3)}})
  if !strings.Contains(stopped.Output, "TS1109") || strings.Contains(stopped.Output, "TS2322") {
    t.Fatalf("expected the syntax error alone: %q", stopped.Output)
  }
  p.edit("src/value.ts", 0)
  other := p.edit("src/other.ts", 1)
  old := CompilationFileInfo(p.host, other)
  found := p.compile("reload", ResidentChange{Invalidate: true})
  if !found.Loaded || !strings.Contains(found.Output, "TS2322") {
    t.Errorf("the reader missed the global: %+v", found)
  }
  if old == nil || old.Signature() != old.Version() {
    t.Error("the reload computed a declaration of the unsettled generation")
  }
}
