package evidence

import (
  "testing"
)

/**
 * Verifies an empty module marker is not an identity.
 *
 * `export {}` exists to make a file a module and declares nothing. Treating an
 * export list as ownership regardless of its contents would report it.
 *
 *  1. Write only an empty export list.
 *  2. Run the rule.
 *  3. Assert silence.
 *  4. Name a local declaration in the list, and assert it is demanded.
 *
 * @evidence contracts/testing.md#behavioral-verification runSingularRule reports nothing for an empty export list, and exactly one finding, which names ambient.ts and marker, once the list holds the local const marker.
 * @evidence contracts/testing.md#independent-expectations `export {}` exists to make a file a module and declares nothing. Treating an export list as ownership regardless of its contents would report it. The authored scenario requires this outcome: Assert silence.
 * @evidence contracts/testing.md#distinguishing-cases The two sources differ by the content of the list. A rule that takes any list for ownership fails the first, and a rule that reads no list fails the second.
 * @evidence contracts/testing.md#execution-ownership TestSingularIgnoresEmptyExportMarkers runs as a Go unit entry in the native package. runSingularRule executes in that process; its fixture files and parsed ASTs are inputs to the owning rules, without installing a consumer or launching a product host.
 */
func TestSingularIgnoresEmptyExportMarkers(t *testing.T) {
  assertNoProblems(t, runSingularRule(t, "src/ambient.ts", `
export {};
`))
  assertReported(t, runSingularRule(t, "src/ambient.ts", `
const marker = 1;
export { marker };
`), "A file takes the name of its public identity, but 'ambient.ts' declares 'marker'.")
}
