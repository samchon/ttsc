package main

import (
  "strings"
  "testing"
)

// TestValidIDZeroAlloc verifies that validID validates lowercase 64-hex SHA-256
// digests accurately with zero heap allocations.
//
//  1. Verify valid lowercase 64-hex digests are accepted and uppercase,
//     wrong-length, and non-hex strings are rejected.
//  2. Measure allocations per run of validID with testing.AllocsPerRun and
//     require zero heap allocations (deterministic allocation guard).
//
// @evidence contracts/testing.md#behavioral-verification Exercises validID directly across valid and invalid inputs and measures heap allocations with testing.AllocsPerRun.
// @evidence contracts/testing.md#independent-expectations Exact lowercase 64-char hex acceptance rules and zero-allocation budget come directly from the hot-path cache lookup contract.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes valid lowercase hex from uppercase hex, short/long lengths, and non-hex characters, and distinguishes zero-alloc validation from hex.DecodeString + strings.ToLower.
// @evidence contracts/testing.md#execution-ownership Pure in-process Go unit test with no filesystem or subprocess I/O.
func TestValidIDZeroAlloc(t *testing.T) {
  valid := strings.Repeat("0123456789abcdef", 4)
  if !validID(valid) {
    t.Fatalf("validID rejected valid lowercase sha256 %q", valid)
  }
  for _, bad := range []string{
    "",
    valid[:63],
    valid + "0",
    strings.ToUpper(valid),
    "g" + valid[1:],
  } {
    if validID(bad) {
      t.Fatalf("validID accepted invalid digest %q", bad)
    }
  }
  allocs := testing.AllocsPerRun(100, func() {
    if !validID(valid) {
      t.Fatal("validID rejected valid digest")
    }
  })
  if allocs != 0 {
    t.Fatalf("validID allocated %.1f times per call, want 0", allocs)
  }
}
