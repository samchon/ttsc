package evidence

import (
  "testing"
)

/**
 * Verifies claim-local disabling does not suppress a source selected by an
 * enabled overlapping claim.
 *
 * `disabled` removes an obligation, not a physical file. Filtering shared
 * inventories by path would make the enabled claim vanish merely because a
 * disabled claim selected the same source.
 *
 *  1. Select one source from disabled and enabled claims.
 *  2. Cite one of two sections of the enabled claim's live reference.
 *  3. Assert the enabled claim still owes the other section, and nothing else
 *     is reported.
 *
 * @evidence contracts/testing.md#behavioral-verification runIndexRule must report exactly the missing acknowledgement of docs/live.md#owed when disabled and enabled claims select the same IShared source, which cites docs/live.md#live.
 * @evidence contracts/testing.md#independent-expectations `disabled` removes an obligation, not a physical file. Filtering shared inventories by path would make the enabled claim vanish merely because a disabled claim selected the same source.
 * @evidence contracts/testing.md#distinguishing-cases The staged claim selects the same physical source but points to a missing reference root, whose failure must stay unreported. The enabled claim must still judge the source: dropping it with the disabled claim reports nothing. TestDisabledClaimCannotCoverAnEnabledSibling supplies the negative enabled-coverage case.
 * @evidence contracts/testing.md#execution-ownership TestDisabledClaimDoesNotSuppressAnEnabledOverlappingSource is a Go unit entry beside the owning evidence package. The repository Go runner executes it in the native test process; fixtures and direct rule calls exercise portable operations without installing a consumer or building a producer.
 */
func TestDisabledClaimDoesNotSuppressAnEnabledOverlappingSource(t *testing.T) {
  assertOwed(t, runIndexRule(t, map[string]string{
    "docs/live.md": "## Live Requirement {#live}\n\n## Owed {#owed}\n",
    "src/shared.ts": `/** @evidence docs/live.md#live Live implementation. */
export interface IShared {}
`,
  }, `{"claims":[
    {
      "type":"typescript",
      "disabled":true,
      "files":["src/shared.ts"],
      "symbol":"type",
      "reference":{"type":"markdown","root":"missing-reference-root","files":["**/*.md"],"symbol":"h2"}
    },
    {
      "type":"typescript",
      "files":["src/shared.ts"],
      "symbol":"type",
      "reference":{"type":"markdown","files":["docs/live.md"],"symbol":"h2"}
    }
  ]}`), "docs/live.md#owed")
}
