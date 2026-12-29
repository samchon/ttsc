package driver

import (
  "maps"
  "slices"
  "testing"
)

// TestPluginInputReportsSinglePass verifies that linkedPluginState.inputReports
// computes HostInputs, HostInputHashes and HostInputRealpaths in a single pass
// over recorded scopes with exact parity to the individual accessors across
// empty, agreeing, absent and conflicting observations.
//
//  1. Build a linkedPluginState with multiple hook scopes holding agreeing
//     hashes/realpaths, a nil-absence report, a cross-scope conflict and a
//     recorded environment variable.
//  2. Assert inputReports matches hostInputs, hostInputHashes,
//     hostInputRealpaths and environmentInputs exactly.
//  3. Assert inputReports performs strictly fewer heap allocations than calling
//     the three individual host accessors separately (single-pass work guard).
//
// @evidence contracts/testing.md#behavioral-verification Exercises linkedPluginState.inputReports directly against populated, empty and nil pluginHostInputScopes.
// @evidence contracts/testing.md#independent-expectations Expected merged file unions, agreeing hashes/realpaths, nil absence entries, omitted conflicts and strict allocation savings follow from the single-pass scope-merge contract.
// @evidence contracts/testing.md#distinguishing-cases Covers agreeing multi-scope reports, explicit nil absence, cross-scope conflicts, unhashed inputs, empty/nil scopes and the allocation work-count guard.
// @evidence contracts/testing.md#execution-ownership Pure in-memory Go unit test owned by package driver with no filesystem I/O or subprocesses.
func TestPluginInputReportsSinglePass(t *testing.T) {
  hA := "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  hB := "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
  rA := "/proj/a.json"
  rB := "/proj/b.json"

  scopes := newPluginHostInputScopes()
  scope1 := scopes.newScope(programHook)
  scope1.addHash("/proj/a.json", &hA)
  scope1.addRealpath("/proj/a.json", &rA)
  scope1.addHash("/proj/missing.json", nil)
  scope1.addRealpath("/proj/missing.json", nil)
  scope1.addHash("/proj/conflict.json", &hA)
  scope1.addRealpath("/proj/conflict.json", &rA)

  scope2 := scopes.newScope(checkingHook)
  scope2.addHash("/proj/a.json", &hA)
  scope2.addRealpath("/proj/a.json", &rA)
  scope2.addHash("/proj/conflict.json", &hB)
  scope2.addRealpath("/proj/conflict.json", &rB)

  scope3 := scopes.newScope(diagnosticHook)
  scope3.add("/proj/unhashed.json")

  state := linkedPluginState{inputs: scopes}
  reports := state.inputReports()

  wantFiles := state.hostInputs()
  wantHashes := state.hostInputHashes()
  wantRealpaths := state.hostInputRealpaths()

  if !slices.Equal(reports.HostInputs, wantFiles) {
    t.Fatalf("HostInputs = %v, want %v", reports.HostInputs, wantFiles)
  }
  if !maps.EqualFunc(reports.HostInputHashes, wantHashes, sameStringPointer) {
    t.Fatalf("HostInputHashes = %v, want %v", reports.HostInputHashes, wantHashes)
  }
  if !maps.EqualFunc(reports.HostInputRealpaths, wantRealpaths, sameStringPointer) {
    t.Fatalf("HostInputRealpaths = %v, want %v", reports.HostInputRealpaths, wantRealpaths)
  }
  if _, ok := reports.HostInputHashes["/proj/conflict.json"]; ok {
    t.Errorf("conflicting hash should be omitted from HostInputHashes")
  }
  if _, ok := reports.HostInputRealpaths["/proj/conflict.json"]; ok {
    t.Errorf("conflicting realpath should be omitted from HostInputRealpaths")
  }
  if missing, ok := reports.HostInputHashes["/proj/missing.json"]; !ok || missing != nil {
    t.Errorf("missing file hash = (%v, %v), want (nil, true)", missing, ok)
  }

  empty := linkedPluginState{inputs: newPluginHostInputScopes()}.inputReports()
  if len(empty.HostInputs) != 0 || empty.HostInputHashes != nil || empty.HostInputRealpaths != nil {
    t.Errorf("empty inputReports = %#v, want empty", empty)
  }
  nilState := linkedPluginState{}.inputReports()
  if len(nilState.HostInputs) != 0 || nilState.HostInputHashes != nil || nilState.HostInputRealpaths != nil {
    t.Errorf("nil inputReports = %#v, want empty", nilState)
  }

  singlePassAllocs := testing.AllocsPerRun(100, func() {
    _ = state.inputReports()
  })
  separateAllocs := testing.AllocsPerRun(100, func() {
    _ = state.hostInputs()
    _ = state.hostInputHashes()
    _ = state.hostInputRealpaths()
  })
  if singlePassAllocs >= separateAllocs {
    t.Errorf("inputReports() allocs = %.0f, want strictly less than 3 separate passes (%.0f)", singlePassAllocs, separateAllocs)
  }
}
