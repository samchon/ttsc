package evidence

import (
  "path/filepath"
  "testing"
)

/**
 * Verifies a rooted TypeScript reference reads a sibling outside the Program.
 *
 * No source imports this implementation and the target has no evidence tags.
 * Its edits, deletion, and restoration must change fresh graph evaluations.
 *
 * 1. Create a Markdown-only project and a sibling code population.
 * 2. Resolve its file link through root/files with an empty Program.
 * 3. Delete and restore the target and assert failure then recovery.
 *
 * @evidence contracts/testing.md#behavioral-verification With a docs project holding review.md and a sibling ../api/example.ts, graphRule.Check over an empty Program and a TypeScript reference with root `../api` must give no diagnostics; after the target is made `export const value = ;` it must report `TypeScript syntax error`, after the target is deleted `Missing TypeScript evidence file`, and after it is restored no diagnostics.
 * @evidence contracts/testing.md#independent-expectations The expectations are authored from the root contract: an explicit root authorizes a sibling that no Program source imports, and edits, deletion and restoration of that file must be reflected by fresh graph runs.
 * @evidence contracts/testing.md#distinguishing-cases One file moved through valid, malformed, absent and restored states within one test; each state has its own literal expectation, and the reporter is rebuilt on each check.
 * @evidence contracts/testing.md#execution-ownership TestFileLinksLoadExplicitExternalRoots is a Go unit entry in the native test process; it drives graphRule.Check through newFileLinkFixture over files in memory with an empty Program, with no consumer install or product host.
 */
func TestFileLinksLoadExplicitExternalRoots(t *testing.T) {
  fixture := newFileLinkFixture(t, nil, `{"claims":[{"type":"markdown","files":["review.md"],"symbol":"h2","reference":{"type":"typescript","root":"../api","files":["*.ts"],"symbol":"property"}}]}`)
  fixture.root = filepath.Join(fixture.root, "docs")
  fixture.write("review.md", "## Review\n<!-- @link ../api/example.ts#Target.property Checks the implementation. -->\n")
  const target = "../api/example.ts"
  fixture.write(target, `export class Target { static property = 1; }`)
  assertNoProblems(t, fixture.check())
  fixture.write(target, `export const value = ;`)
  assertProblemContains(t, fixture.check(), "TypeScript syntax error")
  fixture.inputs.remove(filepath.Join(fixture.root, target))
  assertProblemContains(t, fixture.check(), "Missing TypeScript evidence file")
  fixture.write(target, `export class Target { static property = 2; }`)
  assertNoProblems(t, fixture.check())
}
