package evidence

import (
  "testing"
)

/**
 * Verifies barrel handling falls out of ownership: a file that only re-exports
 * owns nothing and is silent.
 *
 * This is deliberately not an exemption. Re-exports declare nothing here, so a
 * barrel already counts zero, writing a barrel exemption instead would also
 * excuse a barrel that declares three identities of its own.
 *
 *  1. Re-export a namespace, a star, and a named binding from other modules.
 *  2. Run the rule against a file named after none of them.
 *  3. Assert silence.
 *  4. Add a declaration of its own, and assert that one alone is demanded.
 *
 * @evidence contracts/testing.md#behavioral-verification runSingularRule reports nothing for a file of four re-exports, and exactly one finding, which names exports.ts and own, once the file also declares own.
 * @evidence contracts/testing.md#independent-expectations This is deliberately not an exemption. Re-exports declare nothing here, so a barrel already counts zero, writing a barrel exemption instead would also excuse a barrel that declares three identities of its own. The authored scenario requires this outcome: Assert silence.
 * @evidence contracts/testing.md#distinguishing-cases The two sources differ by one declaration below the re-exports. A rule that counts a re-export fails both, and a rule that exempts a barrel fails the second.
 * @evidence contracts/testing.md#execution-ownership TestSingularIgnoresPureBarrelFiles runs as a Go unit entry in the native package. runSingularRule executes in that process; its fixture files and parsed ASTs are inputs to the owning rules, without installing a consumer or launching a product host.
 */
func TestSingularIgnoresPureBarrelFiles(t *testing.T) {
  const source = `
export * from "./alpha";
export * as beta from "./beta";
export { gamma } from "./gamma";
export type { IDelta } from "./delta";
`
  assertNoProblems(t, runSingularRule(t, "src/exports.ts", source))
  assertReported(t, runSingularRule(t, "src/exports.ts", source+"export const own = 1;\n"), "A file takes the name of its public identity, but 'exports.ts' declares 'own'.")
}
