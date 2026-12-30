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
 *  3. Assert the uncited contract is the only finding.
 *
 * @evidence contracts/testing.md#behavioral-verification graphRule.Check runs over two parsed sources: ISale below the claim root ../api, and the unrooted reference of the project. ISale cites IContract through {@link IContract}, and the uncited IOwed must be the only finding.
 * @evidence contracts/testing.md#independent-expectations IContract is cited by the one claim host, and IOwed by none. A resolver that failed to relate the import path to the root of the project would leave IContract owed too.
 * @evidence contracts/testing.md#distinguishing-cases IOwed shows that the claim found its host, because a claim without one is silent.
 * @evidence contracts/testing.md#execution-ownership TestRootedTypeScriptClaimResolvesInlineLinksAcrossProgramRoots is a selectable native Go unit entry. runWorkspaceGraph keeps the two authored modules in memory, parses them with the TypeScript parser shim and runs graphRule.Check in-process; no consumer, build or product host is started.
 */
func TestRootedTypeScriptClaimResolvesInlineLinksAcrossProgramRoots(t *testing.T) {
  assertOwed(t, runWorkspaceGraph(t, map[string]string{
    "api/src/structures/ISale.ts": "import type { IContract } from \"../../../project/src/IContract\";\n/** @evidence {@link IContract} Implements the backend contract. */\nexport interface ISale {}",
    "project/src/IContract.ts":    "export interface IContract {}\nexport interface IOwed {}",
  }, `{"claims":[{
    "type":"typescript",
    "root":"../api",
    "files":["src/structures/**/*.ts"],
    "reference":{
      "type":"typescript",
      "files":["src/IContract.ts"],
      "symbol":"type"
    }
  }]}`), "IOwed")
}
