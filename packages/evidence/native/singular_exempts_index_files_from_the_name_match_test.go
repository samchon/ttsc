package evidence

import (
  "testing"
)

/**
 * Verifies the index exemption is limited to the name: an index file may own
 * one identity of any name.
 *
 * The plugin's own entry point is exactly this shape, one declared identity
 * beside re-export barrels, and no identifier can be named `index`.
 *
 *  1. Declare one identity and re-export two barrels from an index file.
 *  2. Run the rule.
 *  3. Assert silence.
 *  4. Run it against another file name, and assert the identity is demanded.
 *
 * @evidence contracts/testing.md#behavioral-verification runSingularRule reports nothing for src/index.ts, and exactly one finding for the same source in src/entry.ts, which names that file and evidence.
 * @evidence contracts/testing.md#independent-expectations The plugin's own entry point is exactly this shape, one declared identity beside re-export barrels, and no identifier can be named `index`. The authored scenario requires this outcome: Assert silence.
 * @evidence contracts/testing.md#distinguishing-cases The two runs differ by the file name alone, so a rule that sees no identity beside a barrel passes the first and fails the second.
 * @evidence contracts/testing.md#execution-ownership TestSingularExemptsIndexFilesFromTheNameMatch runs as a Go unit entry in the native package. runSingularRule executes in that process; its fixture files and parsed ASTs are inputs to the owning rules, without installing a consumer or launching a product host.
 */
func TestSingularExemptsIndexFilesFromTheNameMatch(t *testing.T) {
  const source = `
export * from "./structures/index";
export const evidence = { name: "evidence" };
export default evidence;
`
  assertNoProblems(t, runSingularRule(t, "src/index.ts", source))
  assertReported(t, runSingularRule(t, "src/entry.ts", source), "A file takes the name of its public identity, but 'entry.ts' declares 'evidence'.")
}
