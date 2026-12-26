import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";
import { openGapWatch } from "../../internal/openGapWatch";

/**
 * Verifies an incomplete directory observation cannot certify unchanged
 * membership after a lost event (#3175).
 *
 * 1. Fail the directory listing or an entry timestamp lookup.
 * 2. Compare disappearance with an I/O error at each operation.
 * 3. Require a full listing only for uncertainty and preserve a known edit.
 *
 * @evidence contracts/testing.md#behavioral-verification The recorded gap reaches the actual directory walk and background listing callback.
 * @evidence contracts/testing.md#independent-expectations An absent entry cannot add a source. An inaccessible entry has unknown membership even if no names were recovered.
 * @evidence contracts/testing.md#distinguishing-cases Treating every error as absence misses the I/O failure. Asking on every error relists after a disappearance.
 * @evidence contracts/testing.md#execution-ownership Each observer owns its reader and subscriptions. All real operations target a private temporary project.
 */
export async function test_watch_topology_rechecks_incomplete_gap_listings(): Promise<void> {
  for (const operation of ["readdir", "lstat"]) {
    for (const code of ["ENOENT", "EIO"]) {
      const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-gap-io-"));
      const member = path.join(root, "main.ts");
      const manifest = path.join(root, "package.json");
      fs.writeFileSync(member, "export {};");
      fs.writeFileSync(manifest, "{}");
      const error = Object.assign(new Error(operation), { code });
      let failures = 0;
      const watch = openGapWatch(root, {
        entries: {
          readdir: async (directory, options) => {
            if (operation === "readdir") {
              ++failures;
              throw error;
            }
            return fs.readdirSync(directory, options);
          },
          lstat: async (file, options) => {
            if (file === manifest) {
              ++failures;
              throw error;
            }
            return fs.lstatSync(file, options);
          },
        },
      });
      try {
        await watch.start([member]);
        fs.appendFileSync(member, "// changed");
        await watch.gap();
        assert.equal(failures, 1);
        assert.equal(
          watch.listings,
          code === "EIO" ? 1 : 0,
          `incomplete gap: ${operation} ${code}`,
        );
        assert.deepEqual(watch.questions, []);
        assert.deepEqual(watch.changes, [{ kind: "compiler", path: member }]);
      } finally {
        watch.close();
      }
    }
  }
}
