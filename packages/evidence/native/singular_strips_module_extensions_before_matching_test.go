package evidence

import (
  "testing"
)

/**
 * Verifies the name match covers the module extensions the graph already reads.
 *
 * `.mts` and `.cts` are ordinary source files to this rule, and a comparison
 * that stripped only `.ts` would leave `handler.mts` comparing as
 * `handler.mts`, reporting a correctly named file.
 *
 *  1. Declare one identity in an `.mts` and a `.cts` file of the same name.
 *  2. Run the rule.
 *  3. Assert both are silent.
 *  4. Assert another file name is reported under either extension.
 *
 * @evidence contracts/testing.md#behavioral-verification runSingularRule accepts handler.mts and handler.cts for the identity handler, and reports entry.mts and entry.cts for it.
 * @evidence contracts/testing.md#independent-expectations `.mts` and `.cts` are ordinary source files to this rule, so the name without the extension decides.
 * @evidence contracts/testing.md#distinguishing-cases The accepted names detect an extension that is not stripped. The reported names detect a rule that skips these files.
 * @evidence contracts/testing.md#execution-ownership TestSingularStripsModuleExtensionsBeforeMatching runs as a Go unit entry in the native package. runSingularRule executes in that process; its fixture files and parsed ASTs are inputs to the owning rules, without installing a consumer or launching a product host.
 */
func TestSingularStripsModuleExtensionsBeforeMatching(t *testing.T) {
  source := `
export const handler = (): void => {};
`
  assertNoProblems(t, runSingularRule(t, "src/handler.mts", source))
  assertNoProblems(t, runSingularRule(t, "src/handler.cts", source))
  assertReported(t, runSingularRule(t, "src/entry.mts", source), "'entry.mts' declares 'handler'")
  assertReported(t, runSingularRule(t, "src/entry.cts", source), "'entry.cts' declares 'handler'")
}
