import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";
import { openGapWatch } from "../../internal/openGapWatch";

/**
 * Verifies a lost event stops costing entry reads once only a complete
 * listing can decide membership (#3174).
 *
 * 1. Supply one directory with 1,024, 1,025 or 4,096 possible additions.
 * 2. Edit an existing member and lose the directory notification.
 * 3. Require a named question at the limit and one listing above it. Count
 *    the probes needed for that decision and check the edit in both cases.
 *
 * @evidence contracts/testing.md#behavioral-verification A recorded notification drives the scanner and the membership host. The entry reader counts actual metadata requests.
 * @evidence contracts/testing.md#independent-expectations The first 1,025 candidates suffice to cross the 1,024 name limit. A known member is independent of the new candidates.
 * @evidence contracts/testing.md#distinguishing-cases Stopping one entry early loses the named question. Scanning the entire directory costs 4,096 probes on the last input.
 * @evidence contracts/testing.md#execution-ownership Directory entries belong to one scanner. The unit owns its member and subscriptions and changes no filesystem functions.
 */
export async function test_watch_topology_limits_gap_entry_probes(): Promise<void> {
  for (const size of [1_024, 1_025, 4_096]) {
    const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-gap-size-"));
    const member = path.join(root, "main.ts");
    fs.writeFileSync(member, "export {};");
    const [source] = fs.readdirSync(root, { withFileTypes: true });
    const named = (name: string): fs.Dirent =>
      Object.create(source!, { name: { value: name } });
    const files = Array.from({ length: size }, (_, i) => named(`new${i}.ts`));
    const stats = fs.lstatSync(member, { bigint: true });
    const recent: fs.BigIntStats = Object.create(stats, {
      ctimeNs: { value: 0n },
    });
    let probes = 0;
    const watch = openGapWatch(root, {
      entries: {
        readdir: async () => [named("package.json"), ...files],
        lstat: async (file) => {
          if (path.basename(file) === "package.json") return stats;
          if (file !== root) ++probes;
          return recent;
        },
      },
    });
    try {
      await watch.start([member]);
      fs.appendFileSync(member, "// changed");
      await watch.gap();
      assert.equal(probes, Math.min(size, 1_025), "excess entry probes");
      assert.equal(watch.listings, size > 1_024 ? 1 : 0);
      assert.deepEqual(
        watch.questions.map((paths) => paths.length),
        size > 1_024 ? [] : [size],
      );
      assert.deepEqual(watch.changes, [{ kind: "compiler", path: member }]);
    } finally {
      watch.close();
    }
  }
}
