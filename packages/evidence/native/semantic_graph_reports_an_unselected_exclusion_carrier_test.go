package evidence

import (
  "strings"
  "testing"
)

/**
 * Verifies graph reports an unselected exclusion carrier.
 *
 * The implemented obligation is properly cited, so the unselected carrier configuration is the relevant failure rather than missing acknowledgment.
 *
 * 1. graphRule.Check rejects vendor/LEDGER.ts as an exclusion carrier outside the declared src file population.
 * 2. Literal vendor path versus src glob independently establishes configuration invalidity, and the diagnostic must name evidenceExcludeCarriers and that exact path.
 *
 * @evidence contracts/testing.md#behavioral-verification graphRule.Check rejects vendor/LEDGER.ts as an exclusion carrier outside the declared src file population with exactly one finding, while pointing evidenceExcludeCarriers at a selected file passes cleanly.
 * @evidence contracts/testing.md#independent-expectations Literal vendor path versus src glob independently establishes configuration invalidity (exact count 1 naming evidenceExcludeCarriers and 'vendor/LEDGER.ts'), contrasted with a selected src carrier (exact count 0).
 * @evidence contracts/testing.md#distinguishing-cases An unselected carrier path outside the claim's src TypeScript population contrasts with a selected carrier path inside it while the single obligation stays cited.
 * @evidence contracts/testing.md#execution-ownership TestEvidenceSemanticGraphReportsAnUnselectedExclusionCarrier owns these assertions. runIndexRule calls graphRule.Check with the preserved src service, document and both unselected and selected carrier options in process.
 */
func TestEvidenceSemanticGraphReportsAnUnselectedExclusionCarrier(t *testing.T) {
  files := map[string]string{
    "docs/spec.md":   "## Implemented {#implemented}\n",
    "src/service.ts": "/** @evidence docs/spec.md#implemented Implements the section. */\nexport function implement(): void {}\n",
  }
  messages := runIndexRule(t, files, `{"claims":[{"name":"operations","type":"typescript","files":["src/**/*.ts"],"evidenceExcludeCarriers":["vendor/LEDGER.ts"],"symbol":"function","reference":{"type":"markdown","files":["docs/spec.md"],"symbol":"h2"}}]}`)
  if len(messages) != 1 || !strings.Contains(messages[0], "evidenceExcludeCarriers") || !strings.Contains(messages[0], "'vendor/LEDGER.ts'") {
    t.Fatalf("expected exactly one unselected-carrier diagnostic naming vendor/LEDGER.ts, got %d: %v", len(messages), messages)
  }

  assertNoProblems(t, runIndexRule(t, files, `{"claims":[{"name":"operations","type":"typescript","files":["src/**/*.ts"],"evidenceExcludeCarriers":["src/service.ts"],"symbol":"function","reference":{"type":"markdown","files":["docs/spec.md"],"symbol":"h2"}}]}`))
}
