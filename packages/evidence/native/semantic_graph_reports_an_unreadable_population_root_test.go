package evidence

import (
  "strings"
  "testing"
)

/**
 * Verifies graph reports an unreadable population root.
 *
 * An absent selected base differs from an available sibling containing pricing.md; the root cause must suppress target-resolution noise.
 *
 * 1. graphRule.Check reports the absent ../documents Markdown root without an unresolved-target derivative; ../docs resolves the same citation silently.
 * 2. The fixture deliberately creates ../docs and not ../documents; the explicit loader message and silent readable sibling are independent failure/recovery expectations.
 *
 * @evidence contracts/testing.md#behavioral-verification graphRule.Check reports the absent ../documents Markdown root without an unresolved-target derivative; ../docs resolves the same citation silently.
 * @evidence contracts/testing.md#independent-expectations The fixture deliberately creates ../docs and not ../documents; the explicit loader message and silent readable sibling are independent failure/recovery expectations.
 * @evidence contracts/testing.md#distinguishing-cases An absent selected base differs from an available sibling containing pricing.md; the root cause must suppress target-resolution noise.
 * @evidence contracts/testing.md#execution-ownership TestEvidenceSemanticGraphReportsAnUnreadablePopulationRoot owns these assertions. runRootedGraph invokes graphRule.Check on a workspace in memory with the original failing root and corrected readable-root option.
 */
func TestEvidenceSemanticGraphReportsAnUnreadablePopulationRoot(t *testing.T) {
  const config = `{"claims":[{"type":"typescript","files":["src/**/*.ts"],"symbol":"type","reference":{"type":"markdown","root":"../documents","files":["requirements/**"],"symbol":"h2"}}]}`
  files := map[string]string{
    "project/src/sale.ts":          "/** @evidence requirements/pricing.md#discounts Discount stacking follows this section. */\nexport interface ISale {}\n",
    "docs/requirements/pricing.md": "## Discount Policy {#discounts}\n",
  }
  messages := runRootedGraph(t, files, config)
  if len(messages) != 1 || !strings.Contains(messages[0], "could not read the markdown root '../documents', which resolves to '") {
    t.Fatalf("absent root must produce exactly one root diagnostic, got %d: %q", len(messages), messages)
  }
  if countProblemsContaining(messages, "Unresolved evidence target") != 0 {
    t.Fatalf("the citation was blamed for an absent root: %q", messages)
  }
  // The same citation resolves below the root that exists, and removing it exposes the obligation.
  repaired := strings.Replace(config, "../documents", "../docs", 1)
  assertNoProblems(t, runRootedGraph(t, files, repaired))
  uncited := map[string]string{
    "project/src/sale.ts":          "export interface ISale {}\n",
    "docs/requirements/pricing.md": files["docs/requirements/pricing.md"],
  }
  missing := runRootedGraph(t, uncited, repaired)
  if len(missing) != 1 || !strings.Contains(missing[0], "Missing acknowledgement for 'requirements/pricing.md#discounts'") {
    t.Fatalf("removing citation under repaired root must report exactly discounts, got %d: %q", len(missing), missing)
  }
}
