package evidence

import (
  "testing"
)

/**
 * Verifies one review per declaration of an identity is not a duplicate.
 *
 * Citations are deduplicated across the blocks of one identity, so reviews are
 * too: an overload set written the normal way, by copying the documentation
 * block onto each signature, must not report `Duplicate @evidenceReview` while
 * every citation is reviewed exactly once. A duplicate is two reviews inside one
 * block, not one review on each half of an identity.
 *
 *  1. Declare two overload signatures, each carrying the same citation and the
 *     same review.
 *  2. Assert nothing is reported.
 *  3. Take the reviews away and assert that the citation is unreviewed once.
 *
 * @evidence contracts/testing.md#behavioral-verification runReviewRule reads identical citation/review blocks on two overload signatures; assertReviewed requires silence, and exactly one unreviewed citation once the review tags are taken away.
 * @evidence contracts/testing.md#independent-expectations Repeated documentation on separate declarations of one semantic identity is valid; duplicates are judged inside a block rather than across copied overload blocks.
 * @evidence contracts/testing.md#distinguishing-cases Two signatures plus an implementation challenge physical-block versus merged-identity counting; targets are not resolved here.
 * @evidence contracts/testing.md#execution-ownership TestReviewSurvivesACopiedDocumentationBlock is a selectable native Go unit entry. runReviewRule parses one supplied source and calls reviewRule.Check in-process with a captured reporter; no target artifact, installed consumer or real compiler host is needed.
 */
func TestReviewSurvivesACopiedDocumentationBlock(t *testing.T) {
  assertReviewed(t, "src/price.ts", `
/**
 * @evidence docs/spec.md#pricing Derives the sale price from this section.
 * @evidenceReview docs/spec.md#pricing Section caps the rate at 30%; both arms clamp to 30.
 */
export function price(input: string): number;
/**
 * @evidence docs/spec.md#pricing Derives the sale price from this section.
 * @evidenceReview docs/spec.md#pricing Section caps the rate at 30%; both arms clamp to 30.
 */
export function price(input: number): number;
export function price(input: any): number {
  return 0;
}
`, "@evidence for 'docs/spec.md#pricing'")
}
