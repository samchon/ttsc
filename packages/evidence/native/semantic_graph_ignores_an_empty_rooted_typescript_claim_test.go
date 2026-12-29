package evidence

import (
  "strings"
  "testing"
)

/**
 * Verifies graph ignores an empty rooted typescript claim.
 *
 * An empty root and a disk-only Ready remain inactive; adding Ready to the Program source map activates the claim. The original project ISale stays outside that root.
 *
 * 1. graphRule.Check leaves empty and disk-only rooted TypeScript claims inactive, then reports missing Alpha when uncited Ready enters ctx.Sources.
 * 2. The literal docs/spec.md#alpha obligation applies only after the independently authored Ready declaration is included in the selected Program sources.
 *
 * @evidence contracts/testing.md#behavioral-verification graphRule.Check leaves empty and disk-only rooted TypeScript claims inactive, then reports missing Alpha when uncited Ready enters ctx.Sources.
 * @evidence contracts/testing.md#independent-expectations The literal docs/spec.md#alpha obligation applies only after the independently authored Ready declaration is included in the selected Program sources.
 * @evidence contracts/testing.md#distinguishing-cases An empty root and a disk-only Ready remain inactive; adding Ready to the Program source map activates the claim. The original project ISale stays outside that root.
 * @evidence contracts/testing.md#execution-ownership TestEvidenceSemanticGraphIgnoresAnEmptyRootedTypescriptClaim owns these assertions. graphRule.Check reads a workspace in memory; runRootedGraph leaves the sibling file outside ctx.Sources and runWorkspaceGraph includes it.
 */
func TestEvidenceSemanticGraphIgnoresAnEmptyRootedTypescriptClaim(t *testing.T) {
  const config = `{"claims":[{"type":"typescript","root":"../shared","files":["src/**/*.ts"],"symbol":"type","reference":{"type":"markdown","files":["docs/**"],"symbol":"h2"}}]}`
  files := map[string]string{
    "project/docs/spec.md": "## Alpha\n",
    "project/src/sale.ts":  "export interface ISale {}\n",
    "shared/.keep":         "",
  }
  assertNoProblems(t, runRootedGraph(t, files, config))

  files["shared/src/Ready.ts"] = "export interface Ready {}\n"
  if outside := runRootedGraph(t, files, config); len(outside) != 0 {
    t.Fatalf("a declaration outside the Program must not populate TypeScript claims: %q", outside)
  }
  // The first declaration that the Program supplies activates the claim.
  activated := runWorkspaceGraph(t, files, config)
  if len(activated) != 1 || !strings.Contains(activated[0], "Missing acknowledgement for 'docs/spec.md#alpha'") {
    t.Fatalf("activating the rooted claim must report exactly Alpha, got %d: %q", len(activated), activated)
  }
}
