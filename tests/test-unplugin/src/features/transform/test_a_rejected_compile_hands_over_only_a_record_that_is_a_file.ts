import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { projectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/projectRecordFile";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { notifyRejectedGenerationInputs } from "../../../../../packages/unplugin/src/core/transform/watch/notifyRejectedGenerationInputs";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a compile that ended without a result hands its host the record of
 * the project only where a file stands for it.
 *
 * Nobody writes to a directory of that name, so a module that depends on one is
 * never told that the project moved. Without a record the module has to be
 * marked, or a persistent cache keeps it.
 *
 * 1. Put nothing, a file or a directory in each of the two places of a record.
 * 2. Reject a compile for a host that accepts both places.
 * 3. Compare what the host is handed, and whether the module is marked, with a
 *    written table.
 *
 * @evidence contracts/testing.md#behavioral-verification The real notification runs over real files, and the host's own callbacks record what they get.
 * @evidence contracts/testing.md#independent-expectations The unit wrote each place, so it knows which one holds a file. The first such place serves the host.
 * @evidence contracts/testing.md#distinguishing-cases A directory is told from a file and from nothing in both places, and a marked module from one with a record.
 * @evidence contracts/testing.md#execution-ownership One in-process unit in a temporary folder, without a compiler or a host.
 */
export function test_a_rejected_compile_hands_over_only_a_record_that_is_a_file(): void {
  const ledger = new TestFailureLedger();
  for (const [first, second, expected] of [
    ["file", "nothing", "first"],
    ["file", "file", "first"],
    ["nothing", "file", "second"],
    ["directory", "file", "second"],
    ["nothing", "nothing", "marked"],
    ["directory", "nothing", "marked"],
    ["nothing", "directory", "marked"],
    ["directory", "directory", "marked"],
  ] as const)
    ledger.row(`${first}, then ${second}`, () => {
      const root = TestProject.physicalPath(
        TestProject.createProject({
          "main.ts": "export {};\n",
          "tsconfig.json": "{}\n",
        }),
      );
      const tsconfig = path.join(root, "tsconfig.json");
      const place = (name: string, state: string): string => {
        const record = projectRecordFile(path.join(root, name), tsconfig);
        fs.mkdirSync(path.dirname(record), { recursive: true });
        if (state === "file") fs.writeFileSync(record, "{}");
        if (state === "directory") fs.mkdirSync(record);
        return record;
      };
      const records = {
        first: place("first", first),
        second: place("second", second),
      };
      const handed: string[] = [];
      notifyRejectedGenerationInputs(
        {
          markVolatile: () => void handed.push("marked"),
          project: {
            fallbackToolDirectory: path.join(root, "second"),
            register: ({ record }) => void handed.push(record),
            toolDirectory: path.join(root, "first"),
          },
        },
        new Error("the compile did not start"),
        path.join(root, "main.ts"),
        { consulted: [], filesystem: DEFAULT_FILESYSTEM_OPERATIONS, tsconfig },
      );
      assert.deepEqual(
        handed,
        [expected === "marked" ? "marked" : records[expected]],
        "what the host is handed after a rejected compile",
      );
    });
  ledger.throwIfFailed("a rejected compile handed over a wrong record");
}
