package evidence

import "testing"

/**
 * Verifies native heading citations, reviews and exclusions satisfy a mixed graph.
 *
 *  1. Match a TypeScript heading review to the authored requirement content.
 *  2. Answer a Markdown checklist with both a heading citation and exclusion.
 *  3. Require a clean graph, including when tagged headings resemble references.
 *
 * @evidence contracts/testing.md#behavioral-verification The native graph rule accepts the TypeScript review and the Markdown citation and exclusion. Tagged headings introduce no extra obligation.
 * @evidence contracts/testing.md#independent-expectations The fixture carries the original authored fingerprint for the requirement and explicit citations for both checklist items.
 * @evidence contracts/testing.md#distinguishing-cases Typed attached JSDoc and Markdown HTML/visible headings reach different carrier parsers. Accepted reviews and exclusions end in the same passing graph.
 * @evidence contracts/testing.md#execution-ownership The Go test calls the real graph rule on prepared fixtures without a consumer installation or compiler host.
 */
func TestGraphAcceptsHeadingCitationReviewsAndExclusions(t *testing.T) {
  findings := runIndexRule(t, map[string]string{
    "docs/requirements.md": `## Coupon stacking {#coupon-stacking}

A buyer may apply at most one coupon per issuer.

### @evidence docs/ideas.md#stacking

Turns the idea into a testable limit.

<!--
## @evidence docs/ideas.md#cap

The cap comes from the note.
-->
`,
    "docs/principles.md": annotationScenePrinciples,
    "docs/guide.md": `# Guide

## Checkout {#checkout}

The checkout explains coupon stacking.

<!--
## @evidence docs/principles.md#show

Shows the limit through one example order.
-->

### @evidenceExclude docs/principles.md#pace

A reference page has no pace to keep.
`,
    "src/applyCoupons.ts": `/**
 * Applies coupons to one order.
 *
 * ## @evidence docs/requirements.md#coupon-stacking
 *
 * Keeps at most one coupon per issuer.
 *
 * ### Selection
 *
 * - Keeps the first coupon each issuer offers.
 *
 * ## @evidenceReview docs/requirements.md#coupon-stacking #384892a
 *
 * Checked the per-issuer filter against the section.
 */
export function applyCoupons(coupons: readonly string[]): readonly string[] {
  return coupons;
}
`,
  }, `{"claims":[
    {"type":"typescript","files":["src/applyCoupons.ts"],"symbol":"function",
     "reference":{"type":"markdown","files":["docs/requirements.md"],"symbol":["h2","h3"],"requireReview":true}},
    {"type":"markdown","files":["docs/guide.md"],"symbol":"h2",
     "reference":{"type":"markdown","files":["docs/principles.md"],"symbol":"h2","checklist":true}}
  ]}`)
  assertNoProblems(t, findings)
}
