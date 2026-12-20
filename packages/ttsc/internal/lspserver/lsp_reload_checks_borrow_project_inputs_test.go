package lspserver

import (
  "path/filepath"
  "testing"
)

// TestLSPReloadChecksBorrowProjectInputs verifies read-only probes skip unrelated files.
//
//  1. Measure both probes on the same URI before and after publishing data files.
//  2. Mutate the public copy and verify the published snapshot remains intact.
//
// @evidence contracts/testing.md#behavioral-verification Both reload entry points run against a real file URI and the public snapshot accessor.
// @evidence contracts/testing.md#independent-expectations Adding only data files leaves the reload decision and allocation count unchanged.
// @evidence contracts/testing.md#distinguishing-cases Internal probes borrow a generation while public callers get mutable copies.
// @evidence contracts/testing.md#execution-ownership The test owns the source and the temporary parent and registers no watchers.
func TestLSPReloadChecksBorrowProjectInputs(t *testing.T) {
  source := &NativePluginSource{}
  file := filepath.Join(t.TempDir(), "data.ts")
  uri := projectInputFileURI(file)
  measure := func() float64 {
    return testing.AllocsPerRun(20, func() {
      if !source.ProjectInputReloadFingerprintsAreCurrent() || source.ProjectInputReloadMatchesChange(uri, nil) {
        t.Fatal("data-only input requested a restart")
      }
    })
  }
  before := measure()
  source.projectInputs.Files = []string{file}
  if after := measure(); after > before {
    t.Errorf("adding a data file raised reload allocations from %g to %g", before, after)
  }
  exposed := source.ProjectInputs()
  exposed.Files[0] = ""
  if source.ProjectInputs().Files[0] != file {
    t.Fatal("public snapshot aliases the published files")
  }
}
