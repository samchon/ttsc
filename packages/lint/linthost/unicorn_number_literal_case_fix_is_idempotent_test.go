package linthost

import "testing"

// TestUnicornNumberLiteralCaseFixIsIdempotent verifies the fixed source is a
// fixed point: re-linting it reports nothing.
//
// A fix that its own rule reports again would make every run rewrite the file.
// The output must also be the documented spelling, because a wrong one that the
// rule accepts would be stable too.
//
//  1. Fix a non-canonical literal of each branch and compare the whole source.
//  2. Run the rule again on the rewritten source.
//  3. Assert the second run finds nothing.
//
// @evidence contracts/testing.md#behavioral-verification Each of the six fixes must apply an edit, equal its authored source and leave a source on which the rule reports nothing.
// @evidence contracts/testing.md#independent-expectations The six independently authored full-source pairs require lowercase decimal exponent/radix markers, uppercase hex digits and unchanged lowercase bigint suffix; expected strings are not computed by the normalizer.
// @evidence contracts/testing.md#distinguishing-cases The six sources cover a decimal exponent, a negative exponent, a radix with its digits, e as a hex digit, a binary prefix and a bigint; the authored text separates a right rewrite from a wrong one that is merely stable.
// @evidence contracts/testing.md#execution-ownership TestUnicornNumberLiteralCaseFixIsIdempotent is a discoverable Go unit host; its literal fixtures and table cases execute the owning engine/fix operations in the shared Go process without consumer installation, native builds or product children. Helper failures retain each input and expected string.
func TestUnicornNumberLiteralCaseFixIsIdempotent(t *testing.T) {
  for _, pair := range []struct{ source, expected string }{
    {"const n = 1E10;\n", "const n = 1e10;\n"},
    {"const n = 2E-5;\n", "const n = 2e-5;\n"},
    {"const n = 0Xff;\n", "const n = 0xFF;\n"},
    {"const n = 0xffe10;\n", "const n = 0xFFE10;\n"},
    {"const n = 0B1010;\n", "const n = 0b1010;\n"},
    {"const n = 0xffn;\n", "const n = 0xFFn;\n"},
  } {
    fixed, applied := runFixSnapshot(t, unicornNumberLiteralCaseRuleName, pair.source)
    if applied == 0 || fixed != pair.expected {
      t.Fatalf("fix of %q applied %d edits and gave %q, want %q", pair.source, applied, fixed, pair.expected)
    }
    _, _, findings := runRuleFindingsSnapshot(
      t,
      unicornNumberLiteralCaseRuleName,
      fixed,
      nil,
    )
    if len(findings) != 0 {
      t.Fatalf("fixed source %q still reports %d findings: %+v", fixed, len(findings), findings)
    }
  }
}
