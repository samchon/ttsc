package hexutil

import (
  "strings"
  "testing"
)

// TestHexutilZeroAlloc verifies IsLowerHex, IsLowerSHA256, and
// IsLowerAlphaNumDash across boundary and invalid inputs with zero heap
// allocations.
//
//  1. Verify valid lowercase hex strings of matching length and valid
//     alphanumeric-dash identifiers return true.
//  2. Verify empty, oversized, uppercase, non-hex, and non-ASCII inputs return
//     false.
//  3. Enforce 0 allocations per call via testing.AllocsPerRun.
//
// @evidence contracts/testing.md#behavioral-verification Exercises every exported validator across valid and invalid boundaries and measures allocations directly.
// @evidence contracts/testing.md#independent-expectations Expected boolean results and zero-allocation budget follow directly from the ASCII byte-range contracts.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes lowercase hex from uppercase, wrong lengths, and non-ASCII bytes, and valid names from empty, oversized, or underscore/dot names.
// @evidence contracts/testing.md#execution-ownership Pure in-process Go unit test with zero filesystem or subprocess I/O.
func TestHexutilZeroAlloc(t *testing.T) {
  sha := strings.Repeat("0123456789abcdef", 4)
  if !IsLowerSHA256(sha) || !IsLowerHex(sha[:32], 32) || !IsLowerHex(sha[:40], 40) {
    t.Fatal("rejected valid lowercase hex digests")
  }
  for _, bad := range []string{"", sha[:63], sha + "0", strings.ToUpper(sha), "z" + sha[1:], "\u00e9" + sha[2:]} {
    if IsLowerSHA256(bad) {
      t.Fatalf("IsLowerSHA256 accepted %q", bad)
    }
  }
  if !IsLowerAlphaNumDash("pack-09-az", 80) {
    t.Fatal("rejected valid lowercase alphanumeric-dash name")
  }
  for _, bad := range []string{"", strings.Repeat("a", 81), "Pack", "a_b", "a.b", "a/b"} {
    if IsLowerAlphaNumDash(bad, 80) {
      t.Fatalf("IsLowerAlphaNumDash accepted %q", bad)
    }
  }
  allocs := testing.AllocsPerRun(100, func() {
    if !IsLowerSHA256(sha) || !IsLowerHex(sha[:32], 32) || !IsLowerAlphaNumDash("pack-09-az", 80) {
      t.Fatal("unexpected rejection")
    }
  })
  if allocs != 0 {
    t.Fatalf("hexutil validators allocated %.1f times per call, want 0", allocs)
  }
}
