package evidence

import (
  "testing"
)

/**
 * Verifies ambient claim hosts: an implicitly exported namespace function can
 * carry a function-scoped evidence declaration.
 *
 * Unit visibility and JSDoc host eligibility share the same public boundary.
 * Fixing only inventory materialization leaves the function visible as
 * evidence but unable to claim its own evidence.
 *
 *  1. Attach an evidence tag to one implicit ambient function.
 *  2. Select function hosts and one Markdown heading.
 *  3. Assert the uncited section is the only finding.
 *
 * @evidence contracts/testing.md#behavioral-verification runIndexRule accepts the citation on an ambient function that the namespace exports implicitly. The uncited section must be the only finding.
 * @evidence contracts/testing.md#independent-expectations Every member of an ambient namespace is public, so its JSDoc hosts a citation like that of an exported function.
 * @evidence contracts/testing.md#distinguishing-cases The function is the only host of the claim. The uncited section shows that the claim found its host, because a claim without one is silent.
 * @evidence contracts/testing.md#execution-ownership TestTypeScriptAmbientNamespaceMembersAreClaimHosts runs as a Go unit entry in the native package. runIndexRule executes in that process; its fixture files and parsed ASTs are inputs to the owning rules, without installing a consumer or launching a product host.
 */
func TestTypeScriptAmbientNamespaceMembersAreClaimHosts(t *testing.T) {
  messages := runIndexRule(t, map[string]string{
    "docs/spec.md": "## Contract\n\n## Owed\n",
    "src/contracts.d.ts": `
export namespace Ambient {
  /** @evidence docs/spec.md#contract This ambient API implements the contract. */
  function run(): void;
}
`,
  }, `{"claims":[{
    "type":"typescript",
    "files":["src/contracts.d.ts"],
    "symbol":"function",
    "reference":{"type":"markdown","files":["docs/spec.md"],"symbol":"h2"}
  }]}`)
  assertOwed(t, messages, "docs/spec.md#owed")
}
