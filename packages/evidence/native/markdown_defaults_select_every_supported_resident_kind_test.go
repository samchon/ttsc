package evidence

import (
  "testing"
)

/**
 * Verifies Markdown defaults: an omitted source and claim symbol selector
 * covers the file plus every resident H1-H4 unit.
 *
 * A quiet result is meaningful only when every default unit actually had to be
 * acknowledged. The fixture cites the file ancestor once so every resident
 * default unit must participate in its scope.
 *
 *  1. Omit both Markdown symbol selectors.
 *  2. Acknowledge the file containing four heading levels.
 *  3. Assert the complete default graph is green.
 *  4. Remove the citation and assert that all five units are owed.
 *
 * @evidence contracts/testing.md#behavioral-verification graphRule.Check runs over a document of four heading levels with both selectors omitted. A citation of the file must leave nothing owed, and without it the file and each of the four headings must be owed.
 * @evidence contracts/testing.md#independent-expectations The omitted selectors select the file and the resident H1 to H4 headings. The five owed targets are authored from the document.
 * @evidence contracts/testing.md#distinguishing-cases The cited run shows that the file covers its headings. The uncited run would lose a target if the default population were smaller.
 * @evidence contracts/testing.md#execution-ownership TestMarkdownDefaultsSelectEverySupportedResidentKind is the selectable Go entry and owns its fixture variants and local closures. It invokes graphRule.Check through the authored project-rule fixture in the native Go process. Its fixture files and parsed TypeScript inputs feed the graph directly; only Markdown/TypeScript populations are configured, so Prisma and Swagger loader gates return before spawning processes.
 */
func TestMarkdownDefaultsSelectEverySupportedResidentKind(t *testing.T) {
  check := func(ledger string) []string {
    t.Helper()
    return runIndexRule(t, map[string]string{
      "docs/spec.md":   "# Product\n## Create\n### Validate\n#### Persist\n",
      "refs/ledger.md": ledger,
    }, `{"claims":[{
      "type":"markdown",
      "files":["refs/ledger.md"],
      "reference":{"type":"markdown","files":["docs/spec.md"]}
    }]}`)
  }
  assertNoProblems(t, check("<!-- @evidence docs/spec.md The whole specification is adopted. -->\n"))
  assertOwed(t, check("The ledger cites nothing.\n"), "docs/spec.md", "docs/spec.md#product", "docs/spec.md#create", "docs/spec.md#validate", "docs/spec.md#persist")
}
