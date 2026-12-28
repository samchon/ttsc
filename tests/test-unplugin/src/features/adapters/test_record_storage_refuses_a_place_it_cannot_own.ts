import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { unpluginState } from "../../../../../packages/ttsc/src/internal/unpluginState";
import { PROJECT_RECORD_DIRECTORY } from "../../../../../packages/unplugin/src/core/bridge/PROJECT_RECORD_DIRECTORY";
import { fallbackRecordStorage } from "../../../../../packages/unplugin/src/core/bridge/fallbackRecordStorage";
import { hostToolDirectory } from "../../../../../packages/unplugin/src/core/bridge/hostToolDirectory";
import { prepareProjectRecordDirectory } from "../../../../../packages/unplugin/src/core/bridge/prepareProjectRecordDirectory";
import { privateProjectRecordAvailable } from "../../../../../packages/unplugin/src/core/bridge/privateProjectRecordAvailable";
import { farmRecordFallback } from "../../../../../packages/unplugin/src/core/farm/farmRecordFallback";
import { farmRelates } from "../../../../../packages/unplugin/src/core/farm/farmRelates";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies records are stored only in a directory that the adapter owns, and
 * that asking for a place changes nothing on the disk.
 *
 * A host decides from this answer whether it may keep a persistent cache. A yes
 * for a place that later refuses the record would let the cache restore stale
 * modules, and a probe that created directories would leave them in a project
 * that never needs one.
 *
 * 1. Ask for the installation storage while its directories appear one by one,
 *    then put a file where a directory belongs.
 * 2. Take the write permission from the parent of the next directory.
 * 3. Ask for the private storage of a user before and after it is made, with a
 *    foreign name and with a file in its place.
 * 4. Relate a storage to a root on the same and on another Windows drive.
 *
 * @evidence contracts/testing.md#behavioral-verification The probes and the allocators of both storages run on real directories.
 * @evidence contracts/testing.md#independent-expectations The unit makes every directory itself, so it knows which ones exist, who may write and what a probe must leave alone.
 * @evidence contracts/testing.md#distinguishing-cases Absent, partial, complete, occupied and read-only places each have their own answer. A path of another shape is no private storage at all.
 * @evidence contracts/testing.md#execution-ownership One in-process unit on temporary directories. No adapter or bundler starts.
 */
export function test_record_storage_refuses_a_place_it_cannot_own(): void {
  const ledger = new TestFailureLedger();
  const temporary = (): string =>
    TestProject.physicalPath(TestProject.tmpdir("ttsc-record-storage-"));
  const { available } = prepareProjectRecordDirectory;
  const chain = ["node_modules", ".cache", "ttsc", "unplugin"];
  const recordsOf = (root: string): string =>
    path.join(hostToolDirectory(root), PROJECT_RECORD_DIRECTORY);

  ledger.row("an installation whose directories appear", () => {
    const root = temporary();
    let next = root;
    for (const name of [...chain, PROJECT_RECORD_DIRECTORY]) {
      next = path.join(next, name);
      assert.equal(available(root), true, `${name} can be made`);
      assert.equal(fs.existsSync(next), false, "a probe makes nothing");
      fs.mkdirSync(next);
    }
    assert.equal(available(root), true);
    assert.equal(next, recordsOf(root));
    assert.equal(prepareProjectRecordDirectory(next), next);
  });
  ledger.row("a file in the place of a directory", () => {
    const root = temporary();
    fs.mkdirSync(path.join(root, "node_modules"));
    fs.writeFileSync(path.join(root, "node_modules", ".cache"), "");
    assert.equal(available(root), false);
    assert.throws(
      () => prepareProjectRecordDirectory(recordsOf(root)),
      /unsafe project record directory/,
    );
  });
  // Windows ignores the mode of a directory, and no mode stops root.
  if (process.platform !== "win32" && process.getuid?.() !== 0)
    for (const parent of [".", "node_modules"])
      ledger.row(`a read-only ${parent}`, () => {
        const root = temporary();
        const closed = path.join(root, parent);
        fs.mkdirSync(closed, { recursive: true });
        fs.chmodSync(closed, 0o500);
        try {
          assert.equal(available(root), false);
          assert.throws(() => prepareProjectRecordDirectory(recordsOf(root)), {
            code: "EACCES",
          });
        } finally {
          fs.chmodSync(closed, 0o700);
        }
      });

  const privateRecords = (
    root: string,
    state = unpluginState.userDirectoryName(),
  ): string =>
    path.join(root, state, "hosts", "a".repeat(32), PROJECT_RECORD_DIRECTORY);
  ledger.row("a private storage before and after it is made", () => {
    const root = temporary();
    const directory = privateRecords(root);
    const tool = path.dirname(directory);
    assert.equal(fallbackRecordStorage(directory, false), true);
    assert.equal(fallbackRecordStorage.inventory(directory), "missing");
    assert.equal(
      farmRecordFallback(root, () => tool),
      tool,
    );
    assert.deepEqual(fs.readdirSync(root), [], "a probe makes nothing");
    assert.equal(prepareProjectRecordDirectory(directory, true), directory);
    assert.equal(fallbackRecordStorage(directory, false), true);
    assert.equal(fallbackRecordStorage.inventory(directory), "present");
    const record = path.join(directory, "record.json");
    assert.equal(privateProjectRecordAvailable(record), false);
    fs.writeFileSync(record, "{}");
    assert.equal(privateProjectRecordAvailable(record), true);
    assert.equal(
      privateProjectRecordAvailable(
        path.join(directory, `${"long".repeat(100)}.json`),
      ),
      false,
      "no file system holds a name of this length",
    );
  });
  ledger.row("a private storage of another shape", () => {
    const root = temporary();
    const foreign = privateRecords(root, "somebody-else");
    assert.equal(fallbackRecordStorage(foreign, true), undefined);
    assert.equal(fallbackRecordStorage.inventory(foreign), "blocked");
    assert.equal(
      farmRecordFallback(root, () => path.dirname(foreign)),
      undefined,
    );
    assert.equal(
      farmRecordFallback(root, () => undefined),
      undefined,
    );
    assert.throws(
      () => prepareProjectRecordDirectory(foreign, true),
      /unsafe private project record directory/,
    );
    assert.deepEqual(fs.readdirSync(root), []);
  });
  ledger.row("a place that Farm cannot relate to its root", () => {
    for (const [platform, from, to, related] of [
      ["win32", "C:\\app", "C:\\Users\\me\\state", true],
      ["win32", "C:\\app", "c:\\Users\\me\\state", true],
      ["win32", "C:\\app", "D:\\state", false],
      ["win32", "C:\\app", "\\\\server\\share\\state", false],
      ["linux", "/app", "/home/me/state", true],
    ] as const)
      assert.equal(
        farmRelates(from, to, platform),
        related,
        `${platform}: ${from} to ${to}`,
      );
  });
  ledger.row("a file in the place of the private storage", () => {
    const root = temporary();
    const directory = privateRecords(root);
    assert.equal(fallbackRecordStorage(directory, true), true);
    fs.rmdirSync(directory);
    fs.writeFileSync(directory, "");
    assert.equal(fallbackRecordStorage(directory, true), false);
    assert.equal(fallbackRecordStorage.inventory(directory), "blocked");
  });
  ledger.throwIfFailed("a record storage was judged wrongly");
}
