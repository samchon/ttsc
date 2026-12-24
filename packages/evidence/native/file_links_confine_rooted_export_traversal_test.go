package evidence

import "testing"

/**
 * Verifies rooted exports cannot silently escape into an unconfigured tree.
 *
 * A failed export makes the population incomplete. Reporting empty coverage
 * would hide that failure, while following it would cross the declared boundary.
 *
 * 1. Configure a barrel outside the Program whose re-export leaves its root.
 * 2. Assert the explicit root-boundary failure.
 * 3. Move its implementation into the root and verify recovery.
 *
 * @evidence contracts/testing.md#behavioral-verification With a TypeScript reference rooted at `api`, graphRule.Check is run where api/index.ts re-exports `../private/value`, which must report `re-export leaves the explicitly configured root`; after api/index.ts is rewritten to re-export `./value` and api/value.ts is created, the check must report nothing.
 * @evidence contracts/testing.md#independent-expectations The expectations are authored from the root contract: an explicit root authorizes `./value` but not `../private/value`, so the outside traversal must fail with the boundary reason and the repaired layout must pass.
 * @evidence contracts/testing.md#distinguishing-cases The same link before and after moving the implementation into the root; whether derivative diagnostics are suppressed after the boundary failure is not asserted.
 * @evidence contracts/testing.md#execution-ownership TestFileLinksConfineRootedExportTraversal is a Go unit entry in the native test process; it drives graphRule.Check through newFileLinkFixture over files in memory, with no consumer install or product host.
 */
func TestFileLinksConfineRootedExportTraversal(t *testing.T) {
  fixture := newFileLinkFixture(t, map[string]string{
    "review.md":        "## Review\n<!-- @link api/index.ts#value Reviews the value. -->\n",
    "api/index.ts":     "export { value } from '../private/value';\n",
    "private/value.ts": "export const value = 1;\n",
  }, `{"claims":[{"type":"markdown","files":["review.md"],"symbol":"h2","reference":{"type":"typescript","root":"api","files":["index.ts"],"symbol":"property"}}]}`)
  assertProblemContains(t, fixture.check(), "re-export leaves the explicitly configured root")
  fixture.write("api/index.ts", "export { value } from './value';\n")
  fixture.write("api/value.ts", "export const value = 1;\n")
  assertNoProblems(t, fixture.check())
}
