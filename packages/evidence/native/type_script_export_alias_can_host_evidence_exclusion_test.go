package evidence

import (
  "testing"
)

/**
 * Verifies a callable exported through a local alias remains an eligible JSDoc
 * host, including for an exclusion acknowledgement.
 *
 * Source materialization and claim-host selection use the same public
 * export analysis. Testing only source targets could leave aliased callables
 * visible as evidence while rejecting declarations attached to them.
 *
 *  1. Attach an exclusion to a local arrow-function `const`.
 *  2. Export that declaration under a public alias.
 *  3. Assert each uncited section is the only finding of its claim.
 *
 * @evidence contracts/testing.md#behavioral-verification runIndexRule accepts the exclusion on a local arrow constant that is exported under another name. The uncited section must be the only finding.
 * @evidence contracts/testing.md#independent-expectations Materialization and claim-host selection use the same analysis of public exports, so the alias makes the local constant a function host.
 * @evidence contracts/testing.md#distinguishing-cases The aliased constant is the only host of the claim. The uncited section shows that the claim found its host, because a claim without one is silent.
 * @evidence contracts/testing.md#execution-ownership TestTypeScriptExportAliasCanHostEvidenceExclusion runs as a Go unit entry in the native package. runIndexRule executes in that process; its fixture files and parsed ASTs are inputs to the owning rules, without installing a consumer or launching a product host.
 */
func TestTypeScriptExportAliasCanHostEvidenceExclusion(t *testing.T) {
  messages := runIndexRule(t, map[string]string{
    "docs/spec.md": "## Contract\n\n## Owed\n",
    "src/ref.ts": `
/** @evidenceExclude docs/spec.md#contract This adapter intentionally does not use the contract. */
const local = (): void => {};
export { local as publicAdapter };
`,
  }, `{"claims":[{
    "type":"typescript",
    "files":["src/ref.ts"],
    "symbol":"function",
    "reference":{"type":"markdown","files":["docs/spec.md"],"symbol":"h2"}
  }]}`)
  assertOwed(t, messages, "docs/spec.md#owed")
}
