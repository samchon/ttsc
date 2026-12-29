package linthost

import "testing"

// TestUnicornNumericSeparatorsStyleAgreesWithUpstream verifies the groups that
// `unicorn/numeric-separators-style` asks for in each kind of number.
//
// The rule once read only literals with a separator, and of a decimal one only
// the integer. `1234567890` passed, and `0xAB_CD` was reported.
//
//  1. Report the literals of each kind, with every part of a number, and pass
//     each in its own style.
//  2. Pass the canonical literals, the legacy ones with a leading zero, and
//     those that the scanner refuses.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the rule on parsed TypeScript, and its reported literals are compared.
// @evidence contracts/testing.md#independent-expectations The document and the test file of eslint-plugin-unicorn 64.0.0 state every literal of the table.
// @evidence contracts/testing.md#distinguishing-cases Every reported literal stands beside the same number in its groups, which must pass.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a disk project.
func TestUnicornNumericSeparatorsStyleAgreesWithUpstream(t *testing.T) {
  const rule = "unicorn/numeric-separators-style"
  for _, row := range [][2]string{
    {"0xA_B_CDE_F0", "0xA_BC_DE_F0"},
    {"0xABCDEF", "0xAB_CD_EF"},
    {"0XAB_C_D", "0XAB_CD"},
    {"0xDEADBEEFn", "0xDE_AD_BE_EFn"},
    {"0o12_34_5670", "0o1234_5670"},
    {"0O010101010101", "0O0101_0101_0101"},
    {"0b0_00_0", "0b0000"},
    {"0B10101010101010", "0B10_1010_1010_1010"},
    {"123456789_100n", "123_456_789_100n"},
    {"80_7n", "807n"},
    {"1234567890", "1_234_567_890"},
    {"12_3", "123"},
    {"1_234", "1234"},
    {"9807.1234567", "9807.123_456_7"},
    {"138789.12343_2_42", "138_789.123_432_42"},
    {".000000_1", ".000_000_1"},
    {"12345678.", "12_345_678."},
    {"39804e10000", "39_804e10_000"},
    {"1000e+00010000", "1000e+00_010_000"},
    {"3.65432E-12000", "3.654_32E-12_000"},
  } {
    assertRuleFindingRanges(t, rule, "f("+row[0]+");", row[0])
    assertRuleSkipsSource(t, rule, "f("+row[1]+");")
  }
  for _, source := range []string{
    "0; 1234; 0xe; 0o01; 0b10; 0n; 9807n; 9807.123; .1; 1e10_000; 0777777; 0999999; 0999999.5; NaN; '1234567';",
    // The scanner keeps these literals and reports an error in each.
    "f(1e);", "f(1e+);", "f(123456e, 0);", "f(0x);", "f(0b);", "f(1__000);", "f(123456_);", "f(1e",
  } {
    assertRuleSkipsSource(t, rule, source)
  }
}
