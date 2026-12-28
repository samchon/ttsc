package evidence

import (
  "testing"
)

/**
 * Verifies extension handling: a `.tsx` component matches its base name.
 *
 * The comparison strips one extension, so a component file must match without
 * the reader having to spell the extension into the identity.
 *
 *  1. Export one component from a `.tsx` file of the same name.
 *  2. Run the rule.
 *  3. Assert silence.
 *  4. Export it from a `.tsx` file of another name, and assert it is demanded.
 *
 * @evidence contracts/testing.md#behavioral-verification runSingularRule reports nothing for src/Button.tsx, and exactly one finding for the same source in src/Link.tsx, which names that file and Button.
 * @evidence contracts/testing.md#independent-expectations The comparison strips one extension, so a component file must match without the reader having to spell the extension into the identity. The authored scenario requires this outcome: Assert silence.
 * @evidence contracts/testing.md#distinguishing-cases The two runs differ by the base name alone. A rule that keeps the extension fails the first, and a rule that skips `.tsx` files fails the second.
 * @evidence contracts/testing.md#execution-ownership TestSingularMatchesTsxComponentBaseName runs as a Go unit entry in the native package. runSingularRule executes in that process; its fixture files and parsed ASTs are inputs to the owning rules, without installing a consumer or launching a product host.
 */
func TestSingularMatchesTsxComponentBaseName(t *testing.T) {
  const source = `
export const Button = (): null => null;
`
  assertNoProblems(t, runSingularRule(t, "src/Button.tsx", source))
  assertReported(t, runSingularRule(t, "src/Link.tsx", source), "A file takes the name of its public identity, but 'Link.tsx' declares 'Button'.")
}
