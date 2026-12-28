package evidence

import (
  "testing"
)

/**
 * Verifies the matched name is the public one: an export alias moves the name
 * the file must carry.
 *
 * The alias is what a consumer imports, so the addressable name is the one the
 * bijection is about. Matching the local name instead would let a file be named
 * after something no consumer can reach.
 *
 *  1. Declare a local const and export it under another name.
 *  2. Run the rule against a file named after the alias.
 *  3. Assert silence.
 *  4. Export it without the alias, and assert the local name is demanded.
 *
 * @evidence contracts/testing.md#behavioral-verification runSingularRule reports nothing for a const local exported as Other from src/Other.ts, and exactly one finding, which names Other.ts and local, once the export drops the alias.
 * @evidence contracts/testing.md#independent-expectations The alias is what a consumer imports, so the addressable name is the one the bijection is about. Matching the local name instead would let a file be named after something no consumer can reach. The authored scenario requires this outcome: Assert silence.
 * @evidence contracts/testing.md#distinguishing-cases The two sources differ by the alias alone. A rule that matches the local name fails the first, and a rule that reads no export list fails the second. TestSingularReportsAliasedIdentityUnderItsLocalName keeps the alias and changes the file name.
 * @evidence contracts/testing.md#execution-ownership TestSingularMatchesExportAliasRatherThanLocalName runs as a Go unit entry in the native package. runSingularRule executes in that process; its fixture files and parsed ASTs are inputs to the owning rules, without installing a consumer or launching a product host.
 */
func TestSingularMatchesExportAliasRatherThanLocalName(t *testing.T) {
  assertNoProblems(t, runSingularRule(t, "src/Other.ts", `
const local = 1;
export { local as Other };
`))
  assertReported(t, runSingularRule(t, "src/Other.ts", `
const local = 1;
export { local };
`), "A file takes the name of its public identity, but 'Other.ts' declares 'local'.")
}
