package evidence

import "testing"

/**
 * Verifies inline-link resolution keeps working when the claiming module lives
 * under a sibling TypeScript root.
 *
 * A rooted declaration is displayed as `../api/...`, while its imported module
 * may normalize back into the active backend root. Resolving both locations
 * through the physical project prevents separator and sibling-segment spelling
 * from breaking an otherwise valid citation.
 *
 *  1. Supply a rooted API claim and its imported backend contract in one Program.
 *  2. Cite the imported contract through an inline link.
 *  3. Assert the complete graph resolves without a diagnostic.
 *
 * @evidence contracts/testing.md#behavioral-verification graphRule.Check runs over two parsed sources (api ISale, with claim root ../api, and project IContract, the unrooted reference) under a project rooted at project; ISale cites IContract through {@link IContract} and the captured reporter must receive no message.
 * @evidence contracts/testing.md#independent-expectations The expectation (no diagnostic) follows from the authored layout: the one reference unit IContract is cited by the one claim host, so a correct resolver leaves nothing unresolved or uncovered. A resolver that failed to relate the sibling-root import path to the backend root would surface an unresolved target or missing acknowledgement.
 * @evidence contracts/testing.md#distinguishing-cases Only the accepting case executes: there is no unresolvable-link twin in this entry, and the silence is meaningful only because an unresolved or uncovered unit would be reported.
 * @evidence contracts/testing.md#execution-ownership TestRootedTypeScriptClaimResolvesInlineLinksAcrossProgramRoots is a selectable native Go unit entry. runWorkspaceGraph keeps the two authored modules in memory, parses them with the TypeScript parser shim and runs graphRule.Check in-process; no consumer, build or product host is started.
 */
func TestRootedTypeScriptClaimResolvesInlineLinksAcrossProgramRoots(t *testing.T) {
  assertNoProblems(t, runWorkspaceGraph(t, map[string]string{
    "api/src/structures/ISale.ts": "import type { IContract } from \"../../../project/src/IContract\";\n/** @evidence {@link IContract} Implements the backend contract. */\nexport interface ISale {}",
    "project/src/IContract.ts":    "export interface IContract {}",
  }, `{"claims":[{
    "type":"typescript",
    "root":"../api",
    "files":["src/structures/**/*.ts"],
    "reference":{
      "type":"typescript",
      "files":["src/IContract.ts"],
      "symbol":"type"
    }
  }]}`))
}
