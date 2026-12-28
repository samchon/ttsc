import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { authorKeptConfigs } from "../../internal/authorKeptConfigs";
import { withCapturedTtscCacheCommand } from "../../internal/withCapturedTtscCacheCommand";

/**
 * Verifies `ttsc clean` removes the recorded answers in the private temporary
 * directory of a package, whatever cache it is given, and nothing beside them.
 *
 * The answers belong to the installation, so another cache directory does not
 * hold them. What lies beside them can belong to a run that is still going.
 *
 * 1. Put each kind of recorded answer beside the folder of a run.
 * 2. Clean with the default cache and with another one.
 *
 * @evidence contracts/testing.md#behavioral-verification The production command runs over a real workspace, and the temporary directory is listed afterwards.
 * @evidence contracts/testing.md#independent-expectations The four names are the ones that the tools give their answers. The remaining folder has the name of an owned one.
 * @evidence contracts/testing.md#distinguishing-cases Four kinds of answers go and one folder stays, for both selections of a cache.
 * @evidence contracts/testing.md#execution-ownership Each row owns a temporary workspace, and the command runs in process.
 */
export function test_clean_removes_the_recorded_answers_of_a_package(): void {
  const ledger = new TestFailureLedger();
  for (const cacheDir of [undefined, "elsewhere"])
    ledger.row(`cache ${cacheDir ?? "by default"}`, () => {
      const { root, pkg, kept } = authorKeptConfigs();
      const temporary = path.join(path.dirname(kept), "temp");
      const owned = "ttsc-owned-p1-00000000-aaaaaa";
      for (const name of [
        owned,
        "ttsc-evidence-answers",
        "ttsc-formats",
        "ttsc-graphs",
        "ttsc-lint-config-cache",
      ])
        fs.mkdirSync(path.join(temporary, name), { recursive: true });
      const { status, stderr } = withCapturedTtscCacheCommand(root, [
        "clean",
        "--cwd",
        pkg,
        ...(cacheDir === undefined
          ? []
          : ["--cache-dir", path.join(root, cacheDir)]),
      ]);
      assert.equal(status, 0, stderr);
      assert.deepEqual(fs.readdirSync(temporary), [owned]);
    });
  ledger.throwIfFailed("recorded answers");
}
