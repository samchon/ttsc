package linthost

import (
  "encoding/json"
  "testing"
)

// TestUnicornExplicitLengthCheckAgreesWithUpstream verifies that
// `unicorn/explicit-length-check` accepts one spelling for an empty and one for
// a filled value, and writes it over every other one.
//
// The rule once read the bare number only. `xs.length < 1`, `0 !== xs.length`
// and `!(xs.length > 0)` passed, and it had neither an option nor a fix.
//
//  1. Rewrite each comparison and cast to the spelling of either option value.
//  2. Pass the number, an optional chain and a member that holds no count.
//  3. Suggest the comparison where the number may be the result, and only
//     report a negation that is compared.
//  4. Refuse options of another shape.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the rule on parsed TypeScript with each option, and its findings, fixes and suggestions are compared.
// @evidence contracts/testing.md#independent-expectations The document and the test file of eslint-plugin-unicorn 64.0.0 decide the spellings, and the precedence of ECMAScript decides the parentheses.
// @evidence contracts/testing.md#distinguishing-cases Each spelling is written for an empty and for a filled value, and the passed forms differ from them in one operator, bound or place.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a disk project.
func TestUnicornExplicitLengthCheckAgreesWithUpstream(t *testing.T) {
  const rule = "unicorn/explicit-length-check"
  zero := []string{"!a.length", "a.length == 0", "a.length < 1", "0 === a.length", "0 == a.length", "1 > a.length", "!(a.length > 0)", "!(a.length)", "!Boolean(0 !== a.length)"}
  for _, source := range zero {
    assertFixSnapshot(t, rule, "b("+source+");", "b(a.length === 0);")
  }
  filled := []string{"!!a.length", "a.length != 0", "a.length >= 1", "0 !== a.length", "0 != a.length", "0 < a.length", "1 <= a.length", "!(a.length === 0)", "Boolean(a.length)", "!Boolean(!Boolean(a.length))"}
  for _, source := range append(filled, "a.length !== 0") {
    assertFixSnapshot(t, rule, "b("+source+");", "b(a.length > 0);")
  }
  for _, source := range append(filled, "a.length > 0") {
    assertFixSnapshotWithOptions(t, rule, "b("+source+");", `{"non-zero":"not-equal"}`, "b(a.length !== 0);")
  }
  assertRuleSkipsSourceWithOptions(t, rule, "if (a.length !== 0 || a.size === 0) {}", `{"non-zero":"not-equal"}`)
  assertRuleSkipsSourceWithOptions(t, rule, "if (a.length > 0 || a.size === 0) {}", `{"non-zero":"greater-than"}`)

  assertUnicornRuleRows(t, "main.ts", []unicornRuleRow{
    {rule, "a.length > 1; a.length < 2; a.length !== 1; 0 > a.length; a.length <= 0; a.length === b; a.length; +a.length; Boolean(a.length, 1); new Boolean(a.length); a.length ?? 0; if (a.length ?? b) {} a.length || 1;", nil},
    {rule, "if (a.b) {} if (length) {} if (a[length]) {} if (a['length']) {} if (a?.length) {} if (!a?.b.length) {} a?.length === 0;", nil},
    {rule, "const a = { size: 'b' }; if (a.size) {} const c = { length: -1 }; if (c.length) {} const d = { length: 1.5 }; if (d.length) {} const e = { length: NaN }; if (e.length) {} const f = { b: 1 }; if (f.length) {}", nil},
    {rule, "const a = { size: 1 }; if (a.size) {} const b = { length: c }; if (b.length) {} let d = { size: 'b' }; if (d.size) {} const e = { ...f }; if (e.length) {}", []string{"a.size", "b.length", "d.size", "e.length"}},
    {rule, "a = b.length > 0 && b.length;", []string{"b.length"}},
  })

  for _, row := range [][2]string{
    {"if (a.length && b || !(c.size && d)) {}", "if (a.length > 0 && b || !(c.size > 0 && d)) {}"},
    {"do {} while (a.length); for (; a.length;); b = a.length ? 1 : 2;", "do {} while (a.length > 0); for (; a.length > 0;); b = a.length > 0 ? 1 : 2;"},
    {"function f() { return!a.length }", "function f() { return a.length === 0 }"},
    {"b = void !a.length;", "b = void (a.length === 0);"},
    {"b = c === !a.length;", "b = c === (a.length === 0);"},
    {"b = !a.length as boolean;", "b = (a.length === 0) as boolean;"},
    {"b = !a.length, c;", "b = a.length === 0, c;"},
  } {
    assertFixSnapshot(t, rule, row[0], row[1])
  }
  assertSuggestionSnapshot(t, rule, "f(a.length && b());", "Replace `.length` with `.length > 0`.", "f(a.length > 0 && b());")
  assertSuggestionSnapshot(t, rule, "f(!/* c */a.length);", "Replace `.length` with `.length === 0`.", "f(a.length === 0);")
  assertNoFixSnapshot(t, rule, "if (!a.length > 0) {}")
  if _, _, findings := runRuleFindingsSnapshot(t, rule, "if (!a.length > 0) {}", nil); len(findings[0].Suggestions) != 0 {
    t.Errorf("a compared negation gets the suggestions %+v, want none", findings[0].Suggestions)
  }

  for _, options := range []string{`"not-equal"`, `{"non-zero":"equal"}`, `{"non-zero":null}`, `{"nonZero":"not-equal"}`} {
    if _, err := newRuleSnapshotEngine(rule, json.RawMessage(options)); err == nil {
      t.Errorf("the options %s must be refused", options)
    }
  }
}
