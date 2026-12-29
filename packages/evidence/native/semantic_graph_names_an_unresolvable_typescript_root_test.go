package evidence

import (
  "strings"
  "testing"
)

/**
 * Verifies graph names an unresolvable typescript root.
 *
 * A missing directory contrasts with a repaired Program population carrying a valid Alpha citation and the same population without it; the glob warning must not replace the root cause.
 *
 * 1. graphRule.Check names the missing ../absent root, accepts Program-supplied Ready citing Alpha after repair, and reports missing Alpha when that citation is removed.
 * 2. The literal absent-root diagnostic and docs/spec.md#alpha obligation specify failure, cited recovery, and uncited population failure independently of emitted output.
 *
 * @evidence contracts/testing.md#behavioral-verification graphRule.Check names the missing ../absent root, accepts Program-supplied Ready citing Alpha after repair, and reports missing Alpha when that citation is removed.
 * @evidence contracts/testing.md#independent-expectations The literal absent-root diagnostic and docs/spec.md#alpha obligation specify failure, cited recovery, and uncited population failure independently of emitted output.
 * @evidence contracts/testing.md#distinguishing-cases A missing directory contrasts with a repaired Program population carrying a valid Alpha citation and the same population without it; the glob warning must not replace the root cause.
 * @evidence contracts/testing.md#execution-ownership TestEvidenceSemanticGraphNamesAnUnresolvableTypescriptRoot owns these assertions. runWorkspaceGraph parses supplied Ready source from memory into ctx.Sources and invokes graphRule.Check before root repair and with cited/uncited Program populations; no consumer install runs.
 */
func TestEvidenceSemanticGraphNamesAnUnresolvableTypescriptRoot(t *testing.T) {
  const config = `{"claims":[{"type":"typescript","root":"../absent","files":["src/**/*.ts"],"symbol":"type","reference":{"type":"markdown","files":["docs/**"],"symbol":"h2"}}]}`
  files := map[string]string{
    "project/docs/spec.md": "## Alpha\n",
    "project/src/sale.ts":  "export interface ISale {}\n",
  }
  messages := runWorkspaceGraph(t, files, config)
  if len(messages) != 1 || !strings.Contains(messages[0], "found no directory at the typescript root '../absent'") {
    t.Fatalf("absent root must produce exactly one root diagnostic, got %d: %q", len(messages), messages)
  }
  if countProblemsContaining(messages, "'*' stays within one segment") != 0 {
    t.Fatalf("the glob was blamed for an absent root: %q", messages)
  }

  files["absent/src/Ready.ts"] = "/** @evidence docs/spec.md#alpha Covers Alpha. */\nexport interface Ready {}\n"
  assertNoProblems(t, runWorkspaceGraph(t, files, config))

  files["absent/src/Ready.ts"] = "export interface Ready {}\n"
  uncited := runWorkspaceGraph(t, files, config)
  if len(uncited) != 1 || !strings.Contains(uncited[0], "Missing acknowledgement for 'docs/spec.md#alpha'") {
    t.Fatalf("uncited Ready must produce exactly Alpha obligation, got %d: %q", len(uncited), uncited)
  }
}
