import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { unpluginState } from "ttsc/internal/unplugin-state";

import { PROJECT_RECORD_DIRECTORY } from "../../../../../packages/unplugin/src/core/bridge/PROJECT_RECORD_DIRECTORY";
import { fallbackRecordStorage } from "../../../../../packages/unplugin/src/core/bridge/fallbackRecordStorage";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the private record folder is accepted below a temporary folder on a
 * mapped network drive, and refused below one that is a link.
 *
 * Windows answers the network share for a folder on a mapped drive. The check
 * took that answer for a link and refused every record there
 * (samchon/ttsc#3717).
 *
 * 1. Answer the lookup of a real temporary folder as Windows does for a mapped
 *    drive. Probe the record folder below it, then create it.
 * 2. Answer the folder itself, another folder, and no folder at all.
 *
 * @evidence contracts/testing.md#behavioral-verification The production check walks and creates real folders. Its verdict and the created folders are compared.
 * @evidence contracts/testing.md#independent-expectations Only Windows names a share for a drive, so that answer is accepted there and is another folder elsewhere. Each verdict is written beside its answer.
 * @evidence contracts/testing.md#distinguishing-cases The answer of Windows compared with the asked path fails the share on Windows. A check that asks nothing accepts the link and the missing folder.
 * @evidence contracts/testing.md#execution-ownership In-process over a folder of its own. The answers replace the native lookup through the parameter, so no drive and no network is asked.
 */
export function test_private_records_stay_on_a_mapped_temporary_drive(): void {
  const ledger = new TestFailureLedger();
  for (const [name, answer, accepted] of [
    [
      "the share behind a drive",
      (location: string) =>
        path.win32.join(
          "\\\\server\\share",
          location.slice(path.parse(location).root.length),
        ),
      process.platform === "win32",
    ],
    ["the folder itself", (location: string) => location, true],
    ["another folder", (location: string) => `${location}-target`, false],
    [
      "no folder",
      (location: string): string => {
        throw new Error(`ENOENT: ${location}`);
      },
      false,
    ],
  ] as const)
    ledger.row(name, () => {
      const temporary = TestProject.physicalPath(
        TestProject.tmpdir("ttsc-unplugin-private-"),
      );
      const records = path.join(
        temporary,
        unpluginState.userDirectoryName(),
        "hosts",
        "0".repeat(32),
        PROJECT_RECORD_DIRECTORY,
      );
      assert.equal(
        fallbackRecordStorage(records, false, answer),
        accepted,
        "the probe judges the temporary folder",
      );
      assert.deepEqual(fs.readdirSync(temporary), [], "a probe writes nothing");
      assert.equal(fallbackRecordStorage(records, true, answer), accepted);
      assert.equal(fs.existsSync(records), accepted);
    });
  ledger.throwIfFailed("a temporary folder was judged wrongly");
}
