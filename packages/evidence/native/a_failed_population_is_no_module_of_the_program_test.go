package evidence

import (
  "testing"
)

/**
 * Verifies a population that failed to load leaves the modules of the Program
 * alone.
 *
 * The failure is kept as a mark among the inventories, without a path or a
 * source. A reference that is rooted elsewhere lists the modules of the Program.
 * It took the mark for the module at the project folder and read its source,
 * which ended in a nil pointer.
 *
 *  1. Root one claim in a folder that does not exist.
 *  2. Root the reference of another claim above the project, with files that
 *     match the project folder itself.
 *  3. Require the message of the missing folder and the finding of the healthy
 *     claim, and nothing else.
 *
 * @evidence contracts/testing.md#behavioral-verification runRootedGraph runs the graph rule on both claims, and its messages are counted and compared.
 * @evidence contracts/testing.md#independent-expectations The first claim names a folder that no file is in. The function view cites nothing and api/rate.ts exports one constant, so one acknowledgement is missing.
 * @evidence contracts/testing.md#distinguishing-cases A failed claim stands beside a healthy one whose pattern matches every path, the project folder too.
 * @evidence contracts/testing.md#execution-ownership TestAFailedPopulationIsNoModuleOfTheProgram is a Go unit entry in the native test process. The workspace is in memory, with no consumer install or product host.
 */
func TestAFailedPopulationIsNoModuleOfTheProgram(t *testing.T) {
  messages := runRootedGraph(t, map[string]string{
    "api/rate.ts":             "export const rate = 1;\n",
    "project/docs/pricing.md": "## Discounts {#discounts}\n",
    "project/src/view.ts":     "export function view(): void {}\n",
  }, `{"claims":[
    {
      "type":"typescript",
      "root":"../absent",
      "files":["src/*.ts"],
      "symbol":"type",
      "reference":{"type":"markdown","files":["docs/**"],"symbol":"h2"}
    },
    {
      "type":"typescript",
      "files":["src/*.ts"],
      "symbol":"function",
      "reference":{"type":"typescript","root":"..","files":["**"],"symbol":"property"}
    }
  ]}`)
  assertProblemContains(t, messages, "found no directory at the typescript root '../absent'")
  assertProblemContains(t, messages, "Missing acknowledgement for 'rate'")
  if len(messages) != 2 {
    t.Errorf("%d messages, want 2:\n%q", len(messages), messages)
  }
}
