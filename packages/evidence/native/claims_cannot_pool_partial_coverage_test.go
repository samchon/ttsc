package evidence

import (
  "strings"
  "testing"
)

/**
 * Verifies claim independence: complementary partial claims cannot pool their
 * acknowledgements into one covered evidence population.
 *
 * Each claim sees the same two-unit denominator but acknowledges the opposite
 * half. A union-based implementation would report success even though neither
 * population can account for the complete evidence.
 *
 *  1. Materialize two Markdown evidence units behind two claims.
 *  2. Let each claim acknowledge only one unit.
 *  3. Assert each claim reports its own missing twin and nothing else.
 *
 * @evidence contracts/testing.md#behavioral-verification runIndexRule materializes two independently selected functions citing opposite H2s and requires exactly two findings, each naming one claim and the target that claim misses.
 * @evidence contracts/testing.md#independent-expectations Each claim owns the entire two-section denominator; complementary acknowledgements cannot be unioned across claims.
 * @evidence contracts/testing.md#distinguishing-cases Create and Cancel split coverage in both directions. The claim and the target must stand in one diagnostic, so two swapped or repeated findings fail.
 * @evidence contracts/testing.md#execution-ownership TestClaimsCannotPoolPartialCoverage is a selectable native Go unit entry. Its graph helper parses fixture TypeScript and calls graphRule.Check in the same Go process; in-memory Markdown/TypeScript files are resolver inputs, without an installed consumer or product host.
 */
func TestClaimsCannotPoolPartialCoverage(t *testing.T) {
  messages := runIndexRule(t, map[string]string{
    "docs/spec.md": `## Create
## Cancel
`,
    "src/a.ts": `
/** @evidence docs/spec.md#create Claim A implements creation. */
export function create(): void {}
`,
    "src/b.ts": `
/** @evidence docs/spec.md#cancel Claim B implements cancellation. */
export function cancel(): void {}
`,
  }, `{"claims":[
    {
      "type":"typescript",
      "files":["src/a.ts"],
      "symbol":"function",
      "reference":{"type":"markdown","files":["docs/spec.md"],"symbol":"h2"}
    },
    {
      "type":"typescript",
      "files":["src/b.ts"],
      "symbol":"function",
      "reference":{"type":"markdown","files":["docs/spec.md"],"symbol":"h2"}
    }
  ]}`)
  if len(messages) != 2 {
    t.Fatalf("partial claims produced %d findings:\n%s", len(messages), strings.Join(messages, "\n"))
  }
  for claim, target := range map[string]string{"Claim 1": "cancel", "Claim 2": "create"} {
    owed := 0
    for _, message := range messages {
      if strings.Contains(message, "Missing acknowledgement for 'docs/spec.md#"+target+"'") && strings.Contains(message, claim) {
        owed++
      }
    }
    if owed != 1 {
      t.Errorf("%s must owe '%s' once, but %d findings say so:\n%s", claim, target, owed, strings.Join(messages, "\n"))
    }
  }
}
