package evidence

import (
  "testing"
)

/**
 * Verifies the fallback name: an identity exposed only as a default takes its
 * declared name.
 *
 * `default` names no identity, so a file whose only exposure is a default
 * export has nothing addressable to match. Falling back to the declared name is
 * what makes `export default x` in `x.ts` legal.
 *
 *  1. Declare a local const and default-export it without exporting the name.
 *  2. Run the rule against a file named after the declaration.
 *  3. Assert silence.
 *  4. Run it against another file name, and assert the declared name is demanded.
 *
 * @evidence contracts/testing.md#behavioral-verification runSingularRule reports nothing for src/handler.ts, and exactly one finding for the same source in src/entry.ts, which names that file and handler.
 * @evidence contracts/testing.md#independent-expectations `default` names no identity, so a file whose only exposure is a default export has nothing addressable to match. Falling back to the declared name is what makes `export default x` in `x.ts` legal. The authored scenario requires this outcome: Assert silence.
 * @evidence contracts/testing.md#distinguishing-cases The two runs differ by the file name alone, so a rule that sees no identity behind a default export passes the first and fails the second.
 * @evidence contracts/testing.md#execution-ownership TestSingularFallsBackToDeclaredNameForDefaultOnlyExposure runs as a Go unit entry in the native package. runSingularRule executes in that process; its fixture files and parsed ASTs are inputs to the owning rules, without installing a consumer or launching a product host.
 */
func TestSingularFallsBackToDeclaredNameForDefaultOnlyExposure(t *testing.T) {
  const source = `
const handler = (): void => {};
export default handler;
`
  assertNoProblems(t, runSingularRule(t, "src/handler.ts", source))
  assertReported(t, runSingularRule(t, "src/entry.ts", source), "A file takes the name of its public identity, but 'entry.ts' declares 'handler'.")
}
