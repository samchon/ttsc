package evidence

import "testing"

/**
 * Verifies a healthy Markdown claim matching zero files is inactive.
 *
 * Markdown uses the same own-population gate as TypeScript and Prisma. The
 * missing Prisma root is deliberately placed behind the claim so silence also
 * proves reference loading did not start.
 *
 *  1. Match no Markdown file with the claim glob.
 *  2. Configure an unreadable Prisma reference root.
 *  3. Assert the healthy empty claim and its reference remain silent.
 *  4. Add one file that the glob matches, and require the report of the root.
 *
 * @evidence contracts/testing.md#behavioral-verification runIndexRule must report nothing while the claim glob matches no Markdown file, and exactly the unreadable root `missing-prisma` once docs/absent/guide.md holds an H2.
 * @evidence contracts/testing.md#independent-expectations Markdown uses the same own-population gate as TypeScript and Prisma. The missing Prisma root is deliberately placed behind the claim so silence also proves reference loading did not start. The authored fixture and literal assertions below pin that contract; this test does not treat the reported result as its expected result.
 * @evidence contracts/testing.md#distinguishing-cases Match no Markdown file with the claim glob. Configure an unreadable Prisma reference root. Assert the healthy empty claim and its reference remain silent. The assertions and inputs in this function retain its own failure identity.
 * @evidence contracts/testing.md#execution-ownership TestMarkdownClaimMatchingZeroFilesIsInactive is the selectable Go test entry; its local loops and closures remain owned by this entry. It calls runIndexRule within the native Go test process. Authored fixture files are rule inputs, not a consumer build or product host.
 */
func TestMarkdownClaimMatchingZeroFilesIsInactive(t *testing.T) {
  files := map[string]string{"src/index.ts": "export interface Index {}\n"}
  const config = `{"claims":[{
    "type":"markdown",
    "files":["docs/absent/**/*.md"],
    "symbol":"h2",
    "reference":{
      "type":"prisma",
      "root":"missing-prisma",
      "files":["**/*.prisma"],
      "symbol":"model"
    }
  }]}`
  assertNoProblems(t, runIndexRule(t, files, config))

  files["docs/absent/guide.md"] = "## Guide\n"
  assertReported(t, runIndexRule(t, files, config), "missing-prisma")
}
