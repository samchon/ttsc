package evidence

import (
  "strings"
  "testing"
)

/**
 * Verifies graph reports declaration failures.
 *
 * Four invalid tag/host relations coexist with a valid first citation; all original cause-specific and scope repair assertions remain active.
 *
 * 1. graphRule.Check distinguishes a missing reason, absent target, evidence/exclusion conflict and an out-of-scope interface host.
 * 2. Independently spelled required/absent targets and malformed/conflict/out-of-scope diagnostic fragments specify separate failures and their claim/reference context.
 *
 * @evidence contracts/testing.md#behavioral-verification graphRule.Check distinguishes a missing reason, absent target, evidence/exclusion conflict and an out-of-scope interface host.
 * @evidence contracts/testing.md#independent-expectations Independently spelled required/absent targets and malformed/conflict/out-of-scope diagnostic fragments specify separate failures and their claim/reference context.
 * @evidence contracts/testing.md#distinguishing-cases One fixture holds four failing declarations beside one clean valid citation on first(); the test asserts exact count 4 and binds each cause-specific finding to its exact declaration line while confirming the clean host is not reported.
 * @evidence contracts/testing.md#execution-ownership TestEvidenceSemanticGraphReportsDeclarationFailures owns these assertions. runIndexRule parses every declaration in citations.ts and calls graphRule.Check once; this test owns the complete multi-cause diagnostic population.
 */
func TestEvidenceSemanticGraphReportsDeclarationFailures(t *testing.T) {
  files := map[string]string{
    "docs/spec.md":     "## Required {#required}\n",
    "src/citations.ts": "/** @evidence docs/spec.md#required */\nexport function missingReason(): void {}\n\n/** @evidence docs/spec.md#absent This target does not exist. */\nexport function unresolved(): void {}\n\n/** @evidence docs/spec.md#required First acknowledgement. */\nexport function first(): void {}\n\n/** @evidenceExclude docs/spec.md#required This contradicts the implementation acknowledgement. */\nexport function second(): void {}\n\n/** @evidence docs/spec.md#required A property is outside the selected function hosts. */\nexport interface IOutside {\n  value: string;\n}\n",
  }
  messages := runIndexRule(t, files, "{\"claims\":[{\"type\":\"typescript\",\"files\":[\"src/citations.ts\"],\"symbol\":\"function\",\"reference\":{\"type\":\"markdown\",\"files\":[\"docs/spec.md\"],\"symbol\":\"h2\"}}]}")
  if len(messages) != 4 {
    t.Fatalf("expected exactly 4 declaration failure findings, got %d:\n%s", len(messages), strings.Join(messages, "\n"))
  }
  expected := [][]string{
    {"Malformed @evidence declaration", "src/citations.ts:1"},
    {"Unresolved evidence target 'docs/spec.md#absent'", "src/citations.ts:4", "for Claim 1 across reference 1 (markdown, symbols: h2)"},
    {"Conflicting acknowledgements for 'docs/spec.md#required'", "src/citations.ts:7", "src/citations.ts:10"},
    {"Out-of-scope @evidence host", "src/citations.ts:13", "target 'docs/spec.md#required'"},
  }
  for _, parts := range expected {
    matched := 0
    for _, message := range messages {
      ok := true
      for _, part := range parts {
        if !strings.Contains(message, part) {
          ok = false
          break
        }
      }
      if ok {
        matched++
      }
    }
    if matched != 1 {
      t.Fatalf("expected exactly 1 finding matching %q, got %d in:\n%s", parts, matched, strings.Join(messages, "\n"))
    }
  }
}
