package evidence

import (
  "strings"
  "testing"
)

/**
 * Verifies an uninstalled package is reported once, and nothing is concluded
 * from what it would have published.
 *
 * A population that resolves to nothing produces no obligations, and coverage
 * would then pass. Naming the resolution order tells the author which of the
 * three manifest fields to correct. A citation of the package is no second
 * defect: the installation decides whether its target exists.
 *
 *  1. Select a package that is not installed.
 *  2. Cite a symbol of it through a local module that re-exports the package.
 *  3. Require the one finding that names the package and the resolution order.
 *
 * @evidence contracts/testing.md#behavioral-verification runIndexRule runs the graph rule with a function claim over src/views/** and a TypeScript reference to the uninstalled package `@org/absent`. The findings are exactly one, about the declaration entry of that package.
 * @evidence contracts/testing.md#independent-expectations The expected message is authored from the population contract: a package that resolves to nothing would produce no obligations and coverage would pass, so the failure must name the package and its entry resolution. A target that an unread population may hold is not wrong.
 * @evidence contracts/testing.md#distinguishing-cases A package that is not installed at all; an installed package whose glob matches nothing or whose entry does not publish the glob are owned by sibling entries. The local module resolves, so only the state of the reference can withhold an unreachable-target finding.
 * @evidence contracts/testing.md#execution-ownership TestGraphReportsAnUnresolvablePackageReference is a Go unit entry in the native test process; runIndexRule writes the fixture to a temp directory and calls the graph rule directly, with no consumer install or product host.
 */
func TestGraphReportsAnUnresolvablePackageReference(t *testing.T) {
  messages := runIndexRule(t, map[string]string{
    "src/sdk.ts":          "export { Client } from \"@org/absent\";\n",
    "src/views/detail.ts": "import type { Client } from \"../sdk\";\n/** @evidence {@link Client} Calls it. */\nexport function detail(): void {}\n",
  }, `{"claims":[{
    "type":"typescript",
    "files":["src/views/**"],
    "symbol":"function",
    "reference":{"type":"typescript","package":"@org/absent","symbol":"function"}
  }]}`)
  if len(messages) != 1 || !strings.Contains(messages[0], "could not resolve the declaration entry of package '@org/absent'") {
    t.Fatalf("want one finding about the package, got %q", messages)
  }
}
