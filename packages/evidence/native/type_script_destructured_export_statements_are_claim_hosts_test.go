package evidence

import (
  "testing"
)

/**
 * Verifies destructured claim hosts: statement JSDoc remains eligible for the
 * property bindings resident in an exported pattern.
 *
 * TypeScript attaches leading JSDoc to the variable statement wrapper, while
 * public identities live on nested binding elements. Both nodes must receive
 * the same property-host result.
 *
 *  1. Attach evidence to an exported object binding pattern.
 *  2. Select property hosts and one Markdown heading.
 *  3. Assert each uncited section is the only finding of its claim.
 *
 * @evidence contracts/testing.md#behavioral-verification runIndexRule accepts the citation on an exported object binding pattern under a property claim. The uncited section must be the only finding.
 * @evidence contracts/testing.md#independent-expectations TypeScript attaches leading JSDoc to the variable statement, while the public identity lives on the nested binding element. Both are one property host.
 * @evidence contracts/testing.md#distinguishing-cases The binding is the only host of the claim. The uncited section shows that the claim found its host, because a claim without one is silent.
 * @evidence contracts/testing.md#execution-ownership TestTypeScriptDestructuredExportStatementsAreClaimHosts runs as a Go unit entry in the native package. runIndexRule executes in that process; its fixture files and parsed ASTs are inputs to the owning rules, without installing a consumer or launching a product host.
 */
func TestTypeScriptDestructuredExportStatementsAreClaimHosts(t *testing.T) {
  messages := runIndexRule(t, map[string]string{
    "docs/spec.md": "## Contract\n\n## Owed\n",
    "src/contracts.ts": `
const source = { state: "ready" };
/** @evidence docs/spec.md#contract This binding exposes the contract state. */
export const { state } = source;
`,
  }, `{"claims":[{
    "type":"typescript",
    "files":["src/contracts.ts"],
    "symbol":"property",
    "reference":{"type":"markdown","files":["docs/spec.md"],"symbol":"h2"}
  }]}`)
  assertOwed(t, messages, "docs/spec.md#owed")
}
