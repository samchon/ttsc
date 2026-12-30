package evidence

import "testing"

/**
 * Verifies a documented declaration exported through an alias is silent.
 *
 * The block sits on the declaration, while the export list carries the public
 * name. A rule keyed on the export list would find no block and report a
 * documented declaration.
 *
 *  1. Document a local declaration and export it under another name.
 *  2. Run the rule and require silence.
 *  3. Remove the block and require the public name to be reported.
 *
 * @evidence contracts/testing.md#behavioral-verification runDocumentedRule runs the documented rule with default options over a documented non-exported `interface Local` (with a documented `id`) exported by `export { Local as Other };` and requires no diagnostics; the same source without the block must report exactly `Missing JSDoc on exported type 'Other'`.
 * @evidence contracts/testing.md#independent-expectations The expectation is authored from the documented-rule contract: the block sits on the declaration while the export list carries the public name, and the rule must find the declaration's block rather than look for one at the export list.
 * @evidence contracts/testing.md#distinguishing-cases The two sources differ by the block alone. A rule that ignores aliased exports passes the first and fails the second.
 * @evidence contracts/testing.md#execution-ownership TestDocumentedFindsTheBlockOnAnAliasedDeclaration is a Go unit entry in the native test process; runDocumentedRule parses the source with the TypeScript parser and calls the documented rule directly, with no consumer install or product host.
 */
func TestDocumentedFindsTheBlockOnAnAliasedDeclaration(t *testing.T) {
  const block = "/** The single exported contract. */\n"
  const rest = `interface Local {
  /** Identifier of the contract. */
  id: string;
}
export { Local as Other };
`
  assertNoProblems(t, runDocumentedRule(t, "src/Other.ts", block+rest, ""))
  assertReported(t, runDocumentedRule(t, "src/Other.ts", rest, ""), "Missing JSDoc on exported type 'Other'")
}
