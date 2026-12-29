package evidence

import (
  "strings"
  "testing"
)

/**
 * Verifies graph refuses code evidence to a document.
 *
 * A Markdown file host pointing at an unqualified type exercises the identity boundary rather than a missing Markdown heading or no selected source.
 *
 * 1. graphRule.Check refuses the Markdown citation naming bare ISale because an unqualified TypeScript target has no module identity.
 * 2. The literal bare-symbol fixture independently requires the module-identity error and @link guidance; the test does not claim all code references from documents are illegal.
 *
 * @evidence contracts/testing.md#behavioral-verification graphRule.Check refuses the Markdown citation naming bare ISale with both the module-identity refusal and missing ISale obligation, while a module-qualified relative citation `../src/sale.ts#ISale` passes cleanly.
 * @evidence contracts/testing.md#independent-expectations The literal bare-symbol fixture independently requires the module-identity error, @link guidance, and missing ISale obligation (exact count 2); the qualified twin requires zero findings.
 * @evidence contracts/testing.md#distinguishing-cases An unqualified bare symbol from a Markdown file contrasts with a module-qualified citation to the same TypeScript interface.
 * @evidence contracts/testing.md#execution-ownership TestEvidenceSemanticGraphRefusesCodeEvidenceToADocument owns these assertions. runIndexRule loads the in-memory document and parsed ISale population, then calls graphRule.Check with a TypeScript reference for both bare and qualified forms.
 */
func TestEvidenceSemanticGraphRefusesCodeEvidenceToADocument(t *testing.T) {
  const config = `{"claims":[{"type":"markdown","files":["docs/**/*.md"],"symbol":"file","reference":{"type":"typescript","files":["src/**/*.ts"]}}]}`
  files := map[string]string{
    "src/sale.ts":  "export interface ISale {}\n",
    "docs/spec.md": "<!-- @evidence ISale This document relies on the sale contract. -->\n",
  }
  messages := runIndexRule(t, files, config)
  if len(messages) != 2 {
    t.Fatalf("bare symbol from Markdown must report exactly refusal + missing obligation, got %d: %v", len(messages), messages)
  }
  output := strings.Join(messages, "\n")
  for _, want := range []string{
    "unqualified symbol has no module identity",
    "@link",
    "Missing acknowledgement for 'ISale'",
  } {
    if !strings.Contains(output, want) {
      t.Fatalf("missing %q in %s", want, output)
    }
  }

  qualified := map[string]string{
    "src/sale.ts":  files["src/sale.ts"],
    "docs/spec.md": "<!-- @evidence ../src/sale.ts#ISale This document relies on the sale contract. -->\n",
  }
  assertNoProblems(t, runIndexRule(t, qualified, config))
}
