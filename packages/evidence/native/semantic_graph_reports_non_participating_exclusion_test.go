package evidence

import (
  "strings"
  "testing"
)

/**
 * Verifies a tag that resolves through another claim's reference is reported
 * as non-participating.
 *
 * Targets resolve in the whole graph so two claims can share a source. A tag
 * that resolves only through a foreign reference changes no obligation, and an
 * exclusion in that state looks like an intentional coverage decision.
 *
 * 1. Expose one target only through the second claim's reference, which cites it.
 * 2. Exclude that target from the first claim.
 * 3. Require one finding that names the target, the line, the first claim with
 *    its reference, and the repair.
 *
 * @evidence contracts/testing.md#behavioral-verification An exclusion in First naming only the second claim reference is rejected as non-participating for Claim 1, in one finding with its source location and the repair.
 * @evidence contracts/testing.md#independent-expectations Literal first/second reference documents and claim populations independently establish ownership. Resolution does not confer participation: First owns docs/first.md, and only Second owns docs/second.md.
 * @evidence contracts/testing.md#distinguishing-cases The valid Second citation makes the target resolvable, which separates this placement error from an unresolved target. Exactly two findings are required: the non-participating exclusion on First and the uncovered obligation docs/first.md#first.
 * @evidence contracts/testing.md#execution-ownership TestEvidenceSemanticGraphReportsNonParticipatingExclusion owns these assertions. runIndexRule invokes graphRule.Check once for both typed claims and their in-memory Markdown documents.
 */
func TestEvidenceSemanticGraphReportsNonParticipatingExclusion(t *testing.T) {
  files := map[string]string{
    "docs/first.md":  "## First\n",
    "docs/second.md": "## Second\n",
    "src/first.ts":   "/** @evidenceExclude docs/second.md#second This exclusion belongs to no reference of this claim. */\nexport interface First {}\n",
    "src/second.ts":  "/** @evidence docs/second.md#second This claim owns the target. */\nexport interface Second {}\n",
  }
  messages := runIndexRule(t, files, "{\"claims\":[{\"name\":\"first\",\"type\":\"typescript\",\"files\":[\"src/first.ts\"],\"symbol\":\"type\",\"reference\":{\"type\":\"markdown\",\"files\":[\"docs/first.md\"],\"symbol\":\"h2\"}},{\"name\":\"second\",\"type\":\"typescript\",\"files\":[\"src/second.ts\"],\"symbol\":\"type\",\"reference\":{\"type\":\"markdown\",\"files\":[\"docs/second.md\"],\"symbol\":\"h2\"}}]}")
  if len(messages) != 2 {
    t.Fatalf("expected exactly 2 findings (non-participating exclusion + missing docs/first.md#first), got %d: %v", len(messages), messages)
  }
  assertProblemContains(t, messages, "Missing acknowledgement for 'docs/first.md#first'")
  for _, message := range messages {
    if !strings.Contains(message, "Non-participating @evidenceExclude target 'docs/second.md#second'") {
      continue
    }
    for _, want := range []string{
      "src/first.ts:1",
      "Claim 1 ('first') across reference 1",
      "must discharge at least one obligation",
    } {
      if !strings.Contains(message, want) {
        t.Errorf("the non-participating finding lacks %q: %s", want, message)
      }
    }
    return
  }
  t.Fatalf("the foreign exclusion was not reported as non-participating: %v", messages)
}
