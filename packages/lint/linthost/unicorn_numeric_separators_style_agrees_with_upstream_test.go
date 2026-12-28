package linthost

import (
  "encoding/json"
  "testing"
)

// TestUnicornNumericSeparatorsStyleAgreesWithUpstream verifies the groups that
// `unicorn/numeric-separators-style` writes into each kind of number.
//
// The rule once read only literals with a separator, and of a decimal one only
// the integer. `1234567890` passed, `0xAB_CD` was reported, and neither an
// option nor a fix existed.
//
//  1. Rewrite the literals of each kind, with every part of a number.
//  2. Pass the canonical literals, the legacy ones with a leading zero, and
//     those that the scanner refuses.
//  3. Set each option, alone and against the one above it.
//  4. Refuse options of another shape.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the rule on parsed TypeScript with each option, and its findings and fixed literals are compared.
// @evidence contracts/testing.md#independent-expectations The document and the test file of eslint-plugin-unicorn 64.0.0 state every literal of the table.
// @evidence contracts/testing.md#distinguishing-cases Every rewritten literal is run again and must pass, and an option changes the answer for a literal that the default decides otherwise.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a disk project.
func TestUnicornNumericSeparatorsStyleAgreesWithUpstream(t *testing.T) {
  const rule = "unicorn/numeric-separators-style"
  rewrites := []struct{ options, source, want string }{
    {"", "0xA_B_CDE_F0", "0xA_BC_DE_F0"},
    {"", "0xABCDEF", "0xAB_CD_EF"},
    {"", "0XAB_C_D", "0XAB_CD"},
    {"", "0xDEADBEEFn", "0xDE_AD_BE_EFn"},
    {"", "0o12_34_5670", "0o1234_5670"},
    {"", "0O010101010101", "0O0101_0101_0101"},
    {"", "0b0_00_0", "0b0000"},
    {"", "0B10101010101010", "0B10_1010_1010_1010"},
    {"", "123456789_100n", "123_456_789_100n"},
    {"", "80_7n", "807n"},
    {"", "1234567890", "1_234_567_890"},
    {"", "12_3", "123"},
    {"", "1_234", "1234"},
    {"", "9807.1234567", "9807.123_456_7"},
    {"", "138789.12343_2_42", "138_789.123_432_42"},
    {"", ".000000_1", ".000_000_1"},
    {"", "12345678.", "12_345_678."},
    {"", "39804e10000", "39_804e10_000"},
    {"", "1000e+00010000", "1000e+00_010_000"},
    {"", "3.65432E-12000", "3.654_32E-12_000"},
    {`{"number":{"minimumDigits":0}}`, "1234", "1_234"},
    {`{"number":{"minimumDigits":6}}`, "1000000", "1_000_000"},
    {`{"number":{"groupLength":4}}`, "10_000_000_000", "100_0000_0000"},
    {`{"hexadecimal":{"groupLength":1}}`, "0xA_B_CD", "0xA_B_C_D"},
    {`{"onlyIfContainsSeparator":true}`, "12_345678.12345678e12345678", "12_345_678.123_456_78e12_345_678"},
    {`{"onlyIfContainsSeparator":true,"binary":{"onlyIfContainsSeparator":false}}`, "0b10101010", "0b1010_1010"},
    {`{"octal":{"onlyIfContainsSeparator":true}}`, "0b10101010", "0b1010_1010"},
  }
  for _, row := range rewrites {
    assertFixSnapshotWithOptions(t, rule, "f("+row.source+");", row.options, "f("+row.want+");")
    assertRuleSkipsSourceWithOptions(t, rule, "f("+row.want+");", row.options)
  }
  for _, row := range [][2]string{
    {"", "0; 1234; 0xe; 0o01; 0b10; 0n; 9807n; 9807.123; .1; 1e10_000; 0777777; 0999999; 0999999.5; NaN; '1234567';"},
    // The scanner keeps these literals and reports an error in each.
    {"", "f(1e);"},
    {"", "f(1e+);"},
    {"", "f(123456e, 0);"},
    {"", "f(0x);"},
    {"", "f(0b);"},
    {"", "f(1__000);"},
    {"", "f(123456_);"},
    {"", "f(1e"},
    {`{"number":{"minimumDigits":6}}`, "10000;"},
    {`{"onlyIfContainsSeparator":true}`, "0b10101010; 0o76543210; 0xfedcba97; 12345678.12345678e12345678;"},
    {`{"onlyIfContainsSeparator":true,"binary":{"onlyIfContainsSeparator":false}}`, "0o76543210;"},
    {`{"octal":{"onlyIfContainsSeparator":true}}`, "0o76543210;"},
  } {
    assertRuleSkipsSourceWithOptions(t, rule, row[1], row[0])
  }

  for _, options := range []string{
    `true`, `{"decimal":{}}`, `{"number":3}`, `{"number":null}`, `{"number":{"groupLength":0}}`, `{"number":{"minimumDigits":-1}}`,
    `{"number":{"groupLength":1.5}}`, `{"number":{"group":3}}`, `{"onlyIfContainsSeparator":1}`, `{"octal":{"onlyIfContainsSeparator":null}}`,
  } {
    if _, err := newRuleSnapshotEngine(rule, json.RawMessage(options)); err == nil {
      t.Errorf("the options %s must be refused", options)
    }
  }
}
