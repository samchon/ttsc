package evidence

import "testing"

/**
 * Verifies a matched Markdown file without the selected heading is inactive.
 *
 * File matching alone does not create a claim host. An H1-only document under
 * an H2 claim has no selected own unit, so the unreadable reference behind it
 * must not be loaded or diagnosed.
 *
 *  1. Match one Markdown file containing an H1 but no H2.
 *  2. Select H2 claim hosts and configure an unreadable Prisma reference.
 *  3. Assert the healthy zero-selected claim remains silent.
 *  4. Add one H2 to the file, and require the report of the root.
 *
 * @evidence contracts/testing.md#behavioral-verification runIndexRule must report nothing while the matched document holds only an H1, and exactly the unreadable root `missing-prisma` once it holds an H2.
 * @evidence contracts/testing.md#independent-expectations File matching alone does not create a claim host. An H1-only document under an H2 claim has no selected own unit, so the unreadable reference behind it must not be loaded or diagnosed. The authored fixture and literal assertions below pin that contract; this test does not treat the reported result as its expected result.
 * @evidence contracts/testing.md#distinguishing-cases Match one Markdown file containing an H1 but no H2. Select H2 claim hosts and configure an unreadable Prisma reference. Assert the healthy zero-selected claim remains silent. The assertions and inputs in this function retain its own failure identity.
 * @evidence contracts/testing.md#execution-ownership TestMarkdownClaimWithoutItsSelectedHeadingIsInactive is the selectable Go test entry; its local loops and closures remain owned by this entry. It calls runIndexRule within the native Go test process. Authored fixture files are rule inputs, not a consumer build or product host.
 */
func TestMarkdownClaimWithoutItsSelectedHeadingIsInactive(t *testing.T) {
  files := map[string]string{
    "docs/README.md": "# Overview\n",
    "src/index.ts":   "export interface Index {}\n",
  }
  const config = `{"claims":[{
    "type":"markdown",
    "files":["docs/**/*.md"],
    "symbol":"h2",
    "reference":{
      "type":"prisma",
      "root":"missing-prisma",
      "files":["**/*.prisma"],
      "symbol":"model"
    }
  }]}`
  assertNoProblems(t, runIndexRule(t, files, config))

  files["docs/README.md"] = "# Overview\n\n## Scope\n"
  assertReported(t, runIndexRule(t, files, config), "missing-prisma")
}
