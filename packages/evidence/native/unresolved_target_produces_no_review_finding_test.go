package evidence

import (
  "strings"
  "testing"
)

/**
 * Verifies a resolution failure produces no review finding.
 *
 * A citation whose target does not resolve has one repair, and the resolution
 * diagnostic names it. A review finding derived from the same tag would name a
 * second repair that cannot be performed until the first one is, and this plugin
 * already suppresses derivative findings for exactly that reason elsewhere.
 *
 *  1. Cite a heading no document declares, under a reference requiring review.
 *  2. Assert the unresolved-target diagnostic is reported and no review
 *     diagnostic accompanies it.
 *  3. Assert the resolved citation beside it is still judged.
 *
 * @evidence contracts/testing.md#behavioral-verification runIndexRule reports unresolved Refunds beside a Pricing citation whose review has no fingerprint. Messages naming Refunds must not also name a review, and the review of Pricing must be reported.
 * @evidence contracts/testing.md#independent-expectations Resolution failure cannot establish a review obligation for a nonexistent target.
 * @evidence contracts/testing.md#distinguishing-cases The invalid Refunds citation shares a host with Pricing and its review tag. The finding about Pricing shows that reviews are judged in the same run.
 * @evidence contracts/testing.md#execution-ownership TestUnresolvedTargetProducesNoReviewFinding is a selectable native Go unit entry. Its graph helper parses fixture TypeScript and calls graphRule.Check in the same Go process; in-memory Markdown/TypeScript files are resolver inputs, without an installed consumer or product host.
 */
func TestUnresolvedTargetProducesNoReviewFinding(t *testing.T) {
  messages := runIndexRule(t, map[string]string{
    "docs/spec.md": "## Pricing\n\nThe rate is capped at 30%.\n",
    "src/ISale.ts": `/**
 * @evidence docs/spec.md#refunds Applies a refund window.
 * @evidence docs/spec.md#pricing Derives the sale price from this section.
 * @evidenceReview docs/spec.md#pricing Section caps the rate at 30%; price clamps to 30.
 */
export interface ISale {
  price: number;
}
`,
  }, requireReviewConfig)
  assertProblemContains(t, messages, "Unresolved evidence target 'docs/spec.md#refunds'")
  assertProblemContains(t, messages, "Unfingerprinted @evidenceReview for 'docs/spec.md#pricing'")
  // The property is that no *review* finding is derived from the unresolved
  // citation, so both halves are matched: the review tag and the target. The
  // resolution diagnostic spells the target `target '<target>'`, so matching on
  // one phrase alone could not tell a review finding from the resolution message.
  for _, message := range messages {
    if strings.Contains(message, "@evidenceReview") &&
      strings.Contains(message, "docs/spec.md#refunds") {
      t.Fatalf("an unresolved citation produced a review finding:\n%s", message)
    }
  }
}
