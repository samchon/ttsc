package evidence

import (
  "testing"
)

/**
 * Verifies namespace and variable claim hosts: their JSDoc declarations are
 * accepted by the type and property selectors respectively.
 *
 * Materializing a target without making its declaration a legal claim host
 * creates a one-way graph surface. The two claims prove both new kinds can own
 * outgoing evidence edges through the complete rule.
 *
 *  1. Cite one Markdown section from an exported namespace and one variable.
 *  2. Select the matching host kind in two independent claims.
 *  3. Assert each uncited section is the only finding of its claim.
 *
 * @evidence contracts/testing.md#behavioral-verification runIndexRule accepts a citation on an exported namespace under a type claim and one on a constant under a property claim. The uncited section of each document must be the only findings.
 * @evidence contracts/testing.md#independent-expectations Both kinds are units, and a unit that cannot host a citation would be a one-way edge.
 * @evidence contracts/testing.md#distinguishing-cases Each claim has one host of its own. The uncited section shows that the claim found its host, because a claim without one is silent.
 * @evidence contracts/testing.md#execution-ownership TestTypeScriptNamespaceAndVariableDeclarationsAreClaimHosts runs as a Go unit entry in the native package. runIndexRule executes in that process; its fixture files and parsed ASTs are inputs to the owning rules, without installing a consumer or launching a product host.
 */
func TestTypeScriptNamespaceAndVariableDeclarationsAreClaimHosts(t *testing.T) {
  files := map[string]string{
    "docs/namespace.md": "## Namespace\n\n## Owed\n",
    "docs/property.md":  "## Property\n\n## Owed\n",
    "src/namespace.ts": `
/** @evidence docs/namespace.md#namespace The namespace owns this contract. */
export namespace Api {}
`,
    "src/property.ts": `
/** @evidence docs/property.md#property This value exposes the documented state. */
export const state = "ready";
`,
  }
  config := `{"claims":[
    {
      "type":"typescript",
      "files":["src/namespace.ts"],
      "symbol":"type",
      "reference":{"type":"markdown","files":["docs/namespace.md"],"symbol":"h2"}
    },
    {
      "type":"typescript",
      "files":["src/property.ts"],
      "symbol":"property",
      "reference":{"type":"markdown","files":["docs/property.md"],"symbol":"h2"}
    }
  ]}`
  assertOwed(t, runIndexRule(t, files, config), "docs/namespace.md#owed", "docs/property.md#owed")
}
