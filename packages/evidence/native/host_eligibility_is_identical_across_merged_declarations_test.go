package evidence

import (
  "testing"
)

/**
 * Verifies host eligibility does not depend on which half carries the tag.
 *
 * A claim selecting only `type` hosts must accept a citation from either
 * declaration, since both an interface and a namespace are type hosts. If the
 * halves offered different host kinds, the same citation would be in or out of
 * scope depending on where it was written.
 *
 *  1. Select only `type` hosts.
 *  2. Cite from each half in turn.
 *  3. Assert the uncited section is the only finding.
 *
 * @evidence contracts/testing.md#behavioral-verification For two sources (the citation on `interface ISale`, and the same citation on the merged `namespace ISale`), runIndexRule runs the graph rule with a claim selecting only `type` hosts. Each run must owe `docs/spec.md#owed` and report nothing else.
 * @evidence contracts/testing.md#independent-expectations The expectation is authored from the host contract: both an interface and a namespace are type hosts, so the same citation must be in scope whichever half carries it, not in or out depending on where it was written.
 * @evidence contracts/testing.md#distinguishing-cases One subtest for each placement. The uncited section shows that the claim is active, so a citation on either half was accepted by a claim that judges.
 * @evidence contracts/testing.md#execution-ownership TestHostEligibilityIsIdenticalAcrossMergedDeclarations is a Go unit entry in the native test process that loops over two inline fixtures; runIndexRule holds each in memory and calls the graph rule directly, with no consumer install or product host.
 */
func TestHostEligibilityIsIdenticalAcrossMergedDeclarations(t *testing.T) {
  for name, source := range map[string]string{
    "interface host": `
/** @evidence docs/spec.md#sale-price The contract mirrors this pricing rule. */
export interface ISale {
  price: number;
}
export namespace ISale {
  export const version: string = "1";
}
`,
    "namespace host": `
export interface ISale {
  price: number;
}
/** @evidence docs/spec.md#sale-price The companion mirrors this pricing rule. */
export namespace ISale {
  export const version: string = "1";
}
`,
  } {
    t.Run(name, func(t *testing.T) {
      messages := runIndexRule(t, map[string]string{
        "docs/spec.md": "## Sale Price {#sale-price}\n\n## Owed {#owed}\n",
        "src/ISale.ts": source,
      }, `{"claims":[{
      "type":"typescript",
      "files":["src/**"],
      "symbol":"type",
      "reference":{"type":"markdown","files":["docs/spec.md"],"symbol":"h2"}
    }]}`)
      assertOwed(t, messages, "docs/spec.md#owed")
    })
  }
}
