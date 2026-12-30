import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { prunePluginCacheRoot } from "../../../../../packages/ttsc/src/plugin/internal/source/prunePluginCacheRoot";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies one entry that cannot be looked up does not end the collection of
 * plugin binaries (samchon/ttsc#3983).
 *
 * Windows refuses the lookup of a folder while another process deletes it. Such
 * an error left the pass: nothing was removed, no pass was recorded, and the
 * next build started over.
 *
 * 1. Place an entry whose full path is longer than Linux accepts, between two old
 *    entries. The cache lists it, and every lookup by its path fails.
 * 2. Collect: both old entries go, the unreadable one stays, and the pass is
 *    recorded.
 *
 * @evidence contracts/testing.md#behavioral-verification The shipped collector runs over real folders, and the system itself refuses the lookup. The remaining entries and the recorded pass time are compared.
 * @evidence contracts/testing.md#independent-expectations The path limit of Linux is 4095 bytes, and the case authors both lengths. The age of the old entries is authored.
 * @evidence contracts/testing.md#distinguishing-cases The refused entry fails with an error other than a missing path. Its neighbours differ from it only in the length of their names.
 * @evidence contracts/testing.md#execution-ownership The case owns its folders and starts nothing. It creates and removes the long entry through an open folder, which only Linux offers, so other systems skip.
 */
export function test_pruneplugincacheroot_goes_on_past_an_entry_it_cannot_look_up():
  | false
  | void {
  if (process.platform !== "linux") return false;
  const day = 24 * 60 * 60 * 1_000;
  const now = Math.floor(Date.now() / 1_000) * 1_000;
  // The folder and its other entries stay below the limit.
  let root = TestProject.physicalPath(TestProject.tmpdir("ttsc-prune-long-"));
  while (root.length < 3_850)
    root = path.join(root, "d".repeat(Math.min(200, 3_850 - root.length)));
  fs.mkdirSync(root, { recursive: true });
  const long = "l".repeat(250);
  const opened = fs.openSync(root, "r");
  const reached = `/proc/self/fd/${opened}/${long}`;
  try {
    fs.mkdirSync(reached);
    for (const name of ["a", "z"]) {
      fs.mkdirSync(path.join(root, name));
      fs.writeFileSync(
        path.join(root, name, ".last-used"),
        `${now - 31 * day}\n`,
      );
    }
    assert.throws(() => fs.statSync(path.join(root, long)), {
      code: "ENAMETOOLONG",
    });

    prunePluginCacheRoot(root, { force: true, now });

    assert.deepEqual(
      fs
        .readdirSync(root)
        .filter((name) => !name.startsWith(".") && !name.includes(".lock")),
      [long],
      "one entry kept the others from being collected",
    );
    assert.equal(
      fs.readFileSync(path.join(root, ".gc-last-run"), "utf8"),
      `${now}\n`,
    );
  } finally {
    fs.rmSync(reached, { force: true, recursive: true });
    fs.closeSync(opened);
  }
}
