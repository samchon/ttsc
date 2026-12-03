package evidence

import "testing"

/**
 * Verifies a nested Markdown guide can cite a root-relative requirement.
 *
 *  1. Select the guide heading and the separate nested requirement heading.
 *  2. Cite the complete project-relative target from the guide comment.
 *  3. Remove the citation and require the target to become owed.
 *
 * @evidence contracts/testing.md#behavioral-verification The native graph rule accepts the authored project-relative Markdown citation and reports the same target after its removal.
 * @evidence contracts/testing.md#independent-expectations The two files have different ancestors. The documented target names the requirement path from the project root.
 * @evidence contracts/testing.md#distinguishing-cases A valid rooted citation differs from an uncited heading with the same sources and graph config.
 * @evidence contracts/testing.md#execution-ownership The Go unit exercises the real Markdown claim and reference in one native test process with no compiler invocation.
 */
func TestGraphResolvesMarkdownCitationsFromTheProjectRoot(t *testing.T) {
  files := map[string]string{
    "docs/guides/pricing.md": "# Pricing Guide\n\n" +
      "<!-- @evidence docs/requirements/pricing.md#sale-price Uses the approved sale-price definition. -->\n",
    "docs/requirements/pricing.md": "## Sale Price {#sale-price}\n",
  }
  const config = `{"claims":[{
    "type":"markdown","files":["docs/guides/pricing.md"],"symbol":"h1",
    "reference":{"type":"markdown","files":["docs/requirements/pricing.md"],"symbol":"h2"}
  }]}`
  assertNoProblems(t, runIndexRule(t, files, config))
  files["docs/guides/pricing.md"] = "# Pricing Guide\n"
  assertProblemContains(t, runIndexRule(t, files, config), "Missing acknowledgement for 'docs/requirements/pricing.md#sale-price'")
}
