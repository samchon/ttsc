package evidence

import (
  "testing"
)

/**
 * Verifies a tag the parser does attach is not reported.
 *
 * The cases of an unread tag assert that something is said, and a reporter that
 * says it about every tag would satisfy all of them while making the rule unusable.
 * This is the population the repair must leave silent, and it is the ordinary
 * one: a block above a declaration, which is where citations are written.
 *
 *  1. Cite a section from a documentation block on a declaration.
 *  2. Evaluate the same claim.
 *  3. Assert nothing is reported at all, and that the section is owed without the
 *     tag.
 *
 * @evidence contracts/testing.md#behavioral-verification assertSatisfied requires the graph rule to report no problem when the ordinary leading documentation block cites pricing from limit, and to owe the H2 `docs/spec.md#pricing` once the tag is taken away.
 * @evidence contracts/testing.md#independent-expectations The supported JSDoc host and valid literal section citation must both be accepted. Silence is derived from the authored complete graph, rather than used as the expectation for malformed positions.
 * @evidence contracts/testing.md#distinguishing-cases One ordinary attached tag is the negative control for unreadable pattern and line-comment cases; it would fail if the scanner reported every tag indiscriminately.
 * @evidence contracts/testing.md#execution-ownership TestAnAttachedTagIsNotReported is the Go unit entry discovered beside the native package. runIndexRule parses the authored TypeScript fixture and checks its graph in that process; this entry owns its files, its comment position and its assertions.
 */
func TestAnAttachedTagIsNotReported(t *testing.T) {
  assertSatisfied(t, runIndexRule, map[string]string{
    "docs/spec.md": "## Pricing {#pricing}\n",
    "src/contracts.ts": `/** @evidence docs/spec.md#pricing The declaration cites this. */
export const limit = 1;
`,
  }, unreadableTagConfig, owedUnit{"Markdown H2", "docs/spec.md#pricing"})
}
