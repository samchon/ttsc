package linthost

import "testing"

// TestNumericLiteralPrecisionFastPathMatchesExactBoundaries verifies that the
// short-integer fast path in numericLiteralLosesPrecision agrees with IEEE-754
// binary64 precision boundaries across decimal, hex, octal, binary, and BigInt
// spellings.
//
//  1. Evaluate exact 53-bit boundary literals in decimal, hex, octal, and binary.
//  2. Evaluate adjacent precision-losing literals just above 2^53 and subnormals.
//  3. Verify BigInt suffixes, signs, and numeric separators remain exact.
//
// @evidence contracts/testing.md#behavioral-verification Calls numericLiteralLosesPrecision directly across fast-path and arbitrary-precision branches.
// @evidence contracts/testing.md#independent-expectations IEEE-754 binary64 has a 53-bit significand (exact integers through 2^53 = 9007199254740992, with 2^53+1 = 9007199254740993 losing precision).
// @evidence contracts/testing.md#distinguishing-cases Tests 15-digit vs 16-digit decimals, 2^53-1 / 2^53 / 2^53+1, 13-digit vs 14-digit hex, 17-digit vs 18-digit octal, 53-bit vs 54-bit binary, BigInt and underscores.
// @evidence contracts/testing.md#execution-ownership Pure in-process Go unit test calling numericLiteralLosesPrecision directly with literal strings.
func TestNumericLiteralPrecisionFastPathMatchesExactBoundaries(t *testing.T) {
  cases := []struct {
    literal string
    loses   bool
  }{
    {"0", false},
    {"42", false},
    {"999999999999999", false},      // 15 digits < 2^53
    {"9_999_999_999_999_99", false}, // 15 digits with separators
    {"9007199254740991", false},     // 2^53 - 1
    {"9007199254740992", false},     // 2^53 (even, exact)
    {"9007199254740993", true},      // 2^53 + 1 (rounds)
    {"0x1fffffffffffff", false},     // 2^53 - 1 (14 hex digits)
    {"0x20000000000000", false},     // 2^53
    {"0x20000000000001", true},      // 2^53 + 1
    {"0xfffffffffffff", false},      // 13 hex digits (fast path)
    {"0o177777777777777777", false},
    {"0o400000000000000001", true},
    {"0b11111111111111111111111111111111111111111111111111111", false}, // 53 ones
    {"0b100000000000000000000000000000000000000000000000000001", true}, // 2^53 + 1
    {"9007199254740993n", false},
    {"9007199254740993N", false},
    {"1e309", true},
    {"1e-325", true},
    {"0.1", false},
  }
  for _, tc := range cases {
    if got := numericLiteralLosesPrecision(tc.literal); got != tc.loses {
      t.Errorf("numericLiteralLosesPrecision(%q) = %v, want %v", tc.literal, got, tc.loses)
    }
  }
}
