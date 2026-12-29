package driver

import (
  "slices"
  "testing"
)

// TestHostReportMergesAgreeingAndConflictingScopes verifies that
// pluginHostInputScopes.hostReport handles nil/empty scopes, merges agreeing
// hashes and realpaths across scopes in a single pass, and drops conflicting
// or unknown observations while keeping the file in the reported input list.
//
//  1. Call hostReport on a nil receiver and an empty receiver; require nil
//     slices and maps.
//  2. Populate two hook scopes with: one agreeing file (same hash and
//     realpath), one file with conflicting hashes, one file with conflicting
//     realpaths, and one file missing a hash in the second scope.
//  3. Require hostReport to return all sorted file paths, retain only the
//     consistently agreed hashes/realpaths, and drop every conflicting or
//     unknown entry.
//
// @evidence contracts/testing.md#behavioral-verification Exercises pluginHostInputScopes.hostReport, mergeOneObservation, and finalizeObservations directly across multi-scope ledgers.
// @evidence contracts/testing.md#independent-expectations Expected sorted file list and exact retained hash/realpath maps follow the generation-wide proof agreement contract.
// @evidence contracts/testing.md#distinguishing-cases Covers nil scopes, empty scopes, agreeing multi-scope values, conflicting hash values, conflicting realpaths, and missing-in-one-scope unknown observations.
// @evidence contracts/testing.md#execution-ownership Pure in-process Go unit test with zero filesystem I/O or subprocesses.
func TestHostReportMergesAgreeingAndConflictingScopes(t *testing.T) {
  t.Parallel()
  var nilScopes *pluginHostInputScopes
  if files, hashes, realpaths := nilScopes.hostReport(); files != nil || hashes != nil || realpaths != nil {
    t.Fatalf("nil scopes returned %v %v %v", files, hashes, realpaths)
  }

  empty := &pluginHostInputScopes{}
  if files, hashes, realpaths := empty.hostReport(); files != nil || hashes != nil || realpaths != nil {
    t.Fatalf("empty scopes returned %v %v %v", files, hashes, realpaths)
  }

  strPtr := func(s string) *string { return &s }
  scopes := &pluginHostInputScopes{}
  s1 := scopes.newScope(programHook)
  s2 := scopes.newScope(checkingHook)

  s1.addHash("/proj/agree.json", strPtr("h1"))
  s1.addRealpath("/proj/agree.json", strPtr("/real/agree.json"))
  s2.addHash("/proj/agree.json", strPtr("h1"))
  s2.addRealpath("/proj/agree.json", strPtr("/real/agree.json"))

  s1.addHash("/proj/conflict-hash.json", strPtr("hA"))
  s2.addHash("/proj/conflict-hash.json", strPtr("hB"))

  s1.addRealpath("/proj/conflict-real.json", strPtr("/real/a"))
  s2.addRealpath("/proj/conflict-real.json", strPtr("/real/b"))

  s1.addHash("/proj/partial.json", strPtr("hP"))
  s2.add("/proj/partial.json")

  files, hashes, realpaths := scopes.hostReport()
  wantFiles := []string{"/proj/agree.json", "/proj/conflict-hash.json", "/proj/conflict-real.json", "/proj/partial.json"}
  if !slices.Equal(files, wantFiles) {
    t.Fatalf("files = %v, want %v", files, wantFiles)
  }
  if len(hashes) != 1 || hashes["/proj/agree.json"] == nil || *hashes["/proj/agree.json"] != "h1" {
    t.Fatalf("unexpected merged hashes: %v", hashes)
  }
  if len(realpaths) != 1 || realpaths["/proj/agree.json"] == nil || *realpaths["/proj/agree.json"] != "/real/agree.json" {
    t.Fatalf("unexpected merged realpaths: %v", realpaths)
  }
}
