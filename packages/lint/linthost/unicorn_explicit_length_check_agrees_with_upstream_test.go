package linthost

import "testing"

// TestUnicornExplicitLengthCheckAgreesWithUpstream verifies that
// `unicorn/explicit-length-check` accepts one spelling for an empty and one for
// a filled value, and names it for every other one.
//
// The rule once read the bare number only. `xs.length < 1`, `0 !== xs.length`
// and `!(xs.length > 0)` passed.
//
//  1. Report each comparison and cast, with the spelling that it stands for.
//  2. Pass the number, an optional chain and a member that holds no count.
//  3. Report the number in a condition, a cast and every `&&`.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the rule on parsed TypeScript, and its reported texts and messages are compared.
// @evidence contracts/testing.md#independent-expectations The document and the test file of eslint-plugin-unicorn 64.0.0 decide the spellings.
// @evidence contracts/testing.md#distinguishing-cases Each spelling is written for an empty and for a filled value, and the passed forms differ from them in one operator, bound or place.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a disk project.
func TestUnicornExplicitLengthCheckAgreesWithUpstream(t *testing.T) {
  const rule = "unicorn/explicit-length-check"
  for message, checks := range map[string][]string{
    "Use `.length === 0` when checking length is zero.":   {"!a.length", "a.length == 0", "a.length < 1", "0 === a.length", "0 == a.length", "1 > a.length", "!(a.length > 0)", "!(a.length)", "!Boolean(0 !== a.length)"},
    "Use `.length > 0` when checking length is not zero.": {"!!a.length", "a.length != 0", "a.length !== 0", "a.length >= 1", "0 !== a.length", "0 != a.length", "0 < a.length", "1 <= a.length", "!(a.length === 0)", "Boolean(a.length)", "!Boolean(!Boolean(a.length))"},
  } {
    for _, check := range checks {
      assertRuleFindingRanges(t, rule, "b("+check+");", check)
      if _, _, findings := runRuleFindingsSnapshot(t, rule, "b("+check+");", nil); len(findings) != 1 || findings[0].Message != message {
        t.Errorf("%s gives %+v, want the message %q", check, findings, message)
      }
    }
  }

  assertUnicornRuleRows(t, "main.ts", []unicornRuleRow{
    {rule, "if (a.length > 0 || a.size === 0) {}", nil},
    {rule, "a.length > 1; a.length < 2; a.length !== 1; 0 > a.length; a.length <= 0; a.length === b; a.length; +a.length; Boolean(a.length, 1); new Boolean(a.length); a.length ?? 0; if (a.length ?? b) {} a.length || 1;", nil},
    {rule, "if (a.b) {} if (length) {} if (a[length]) {} if (a['length']) {} if (a?.length) {} if (!a?.b.length) {} a?.length === 0;", nil},
    {rule, "const a = { size: 'b' }; if (a.size) {} const c = { length: -1 }; if (c.length) {} const d = { length: 1.5 }; if (d.length) {} const e = { length: NaN }; if (e.length) {} const f = { b: 1 }; if (f.length) {}", nil},
    {rule, "const a = { size: 1 }; if (a.size) {} const b = { length: c }; if (b.length) {} let d = { size: 'b' }; if (d.size) {} const e = { ...f }; if (e.length) {}", []string{"a.size", "b.length", "d.size", "e.length"}},
    {rule, "a = b.length > 0 && b.length;", []string{"b.length"}},
    {rule, "if (a.length && b || !(c.size && d)) {}", []string{"a.length", "c.size"}},
    {rule, "do {} while (a.length); for (; b.length;); c = d.length ? 1 : 2;", []string{"a.length", "b.length", "d.length"}},
    {rule, "function f() { return!a.length }", []string{"!a.length"}},
    {rule, "f(a.length && b());", []string{"a.length"}},
    {rule, "f(!/* c */a.length);", []string{"!/* c */a.length"}},
    {rule, "if (!a.length > 0) {}", []string{"!a.length"}},
  })
}
