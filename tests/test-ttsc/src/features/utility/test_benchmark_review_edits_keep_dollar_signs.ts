import assert from "node:assert/strict";

import { AuthoredBackendReview } from "../../internal/AuthoredBackendReview";

/**
 * Verifies a review edit writes the new text as the agent sent it (#3673).
 *
 * 1. Author the files that a backend review covers.
 * 2. Read one whole round through the ledger and finish it with a finding.
 * 3. Replace a line by text with dollar signs and read the file.
 *
 * @evidence contracts/testing.md#behavioral-verification The case calls the tools as the measured agent does and reads the workspace.
 * @evidence contracts/testing.md#independent-expectations The tool promises the edit that its caller wrote, so the file must hold exactly that text.
 * @evidence contracts/testing.md#distinguishing-cases `$&`, `$1`, `$$` and a dollar with a backtick each expand to another text in a replacement string.
 * @evidence contracts/testing.md#execution-ownership The case owns the workspace and the run state, and requests no backend command.
 */
export async function test_benchmark_review_edits_keep_dollar_signs(): Promise<void> {
  const review = new AuthoredBackendReview();
  await review.finishRound("The price has no currency.");

  const newText = "const price = `$${amount}`; // $& $1 $$ $` $'";
  await review.pass("review_edit_file", {
    operation: "replace",
    phase: "correction",
    path: AuthoredBackendReview.SOURCE,
    expectedSha256: review.digest(AuthoredBackendReview.SOURCE),
    replacements: [{ oldText: "OLD", newText }],
  });
  assert.equal(
    review.read(AuthoredBackendReview.SOURCE),
    `before\n${newText}\nafter\n`,
    "the edit expanded the agent's text",
  );
}
