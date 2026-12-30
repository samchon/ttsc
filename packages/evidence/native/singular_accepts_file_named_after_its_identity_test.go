package evidence

import (
  "testing"
)

/**
 * Verifies the name match: a file named after its single identity is silent.
 *
 * The positive anchor for every mismatch complementary case. Without it a rule that
 * fired unconditionally would still satisfy them.
 *
 *  1. Export one interface.
 *  2. Run the rule against a file of the same name.
 *  3. Assert silence.
 *  4. Run it against a file of another name, and assert the interface is demanded.
 *
 * @evidence contracts/testing.md#behavioral-verification runSingularRule reports nothing for src/IShoppingSale.ts, and exactly one finding for the same source in src/ISale.ts, which names that file and IShoppingSale.
 * @evidence contracts/testing.md#independent-expectations The positive anchor for every mismatch complementary case. Without it a rule that fired unconditionally would still satisfy them. The authored scenario requires this outcome: Assert silence.
 * @evidence contracts/testing.md#distinguishing-cases The two runs differ by the file name alone, so a rule that never compares the name passes the first and fails the second.
 * @evidence contracts/testing.md#execution-ownership TestSingularAcceptsFileNamedAfterItsIdentity runs as a Go unit entry in the native package. runSingularRule executes in that process; its fixture files and parsed ASTs are inputs to the owning rules, without installing a consumer or launching a product host.
 */
func TestSingularAcceptsFileNamedAfterItsIdentity(t *testing.T) {
  const source = `
export interface IShoppingSale {
  id: string;
}
`
  assertNoProblems(t, runSingularRule(t, "src/IShoppingSale.ts", source))
  assertReported(t, runSingularRule(t, "src/ISale.ts", source), "A file takes the name of its public identity, but 'ISale.ts' declares 'IShoppingSale'.")
}
