package evidence

import (
  "testing"
)

/**
 * Verifies non-exported declarations are invisible to the rule.
 *
 * The rule is about the public surface. A module with helpers and one export
 * must be judged on the export alone, or every implementation file with private
 * helpers becomes a violation.
 *
 *  1. Declare two local helpers beside one exported identity.
 *  2. Run the rule against a file named after the export.
 *  3. Assert silence.
 *  4. Export one helper, and assert it is counted.
 *
 * @evidence contracts/testing.md#behavioral-verification runSingularRule reports nothing while cache and normalize are local, and exactly one finding that counts normalize at line 3 and publish at line 6 once normalize is exported.
 * @evidence contracts/testing.md#independent-expectations The rule is about the public surface. A module with helpers and one export must be judged on the export alone, or every implementation file with private helpers becomes a violation. The authored scenario requires this outcome: Assert silence.
 * @evidence contracts/testing.md#distinguishing-cases The two sources differ by the export modifier of one helper. A rule that counts declarations fails the first, and a rule that counts only one identity of a file fails the second. The helper cache stays local in both and is never named.
 * @evidence contracts/testing.md#execution-ownership TestSingularIgnoresNonExportedDeclarations runs as a Go unit entry in the native package. runSingularRule executes in that process; its fixture files and parsed ASTs are inputs to the owning rules, without installing a consumer or launching a product host.
 */
func TestSingularIgnoresNonExportedDeclarations(t *testing.T) {
  assertNoProblems(t, runSingularRule(t, "src/publish.ts", `
const cache = new Map<string, string>();
function normalize(value: string): string {
  return value.trim();
}
export const publish = (value: string): string => normalize(value) + cache.size;
`))
  assertReported(t, runSingularRule(t, "src/publish.ts", `
const cache = new Map<string, string>();
export function normalize(value: string): string {
  return value.trim();
}
export const publish = (value: string): string => normalize(value) + cache.size;
`), "A file declares exactly one public identity, but this one declares 2: 'normalize' (line 3), 'publish' (line 6).")
}
