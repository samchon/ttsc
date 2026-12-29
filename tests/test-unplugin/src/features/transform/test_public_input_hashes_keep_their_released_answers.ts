import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import * as api from "../../../../../packages/unplugin/src/api";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the public entry of the package keeps the input hash helpers of
 * 0.41.2, with the answers that they gave there.
 *
 * Nothing in this repository calls `collectProjectInputHashes` or
 * `collectExternalInputHashes`, so only this unit tells when a name or an
 * answer that another package reads is gone (samchon/ttsc#3912).
 *
 * 1. Look up each name in the public entry.
 * 2. Hash a project of two sources, then make one of them unreadable.
 * 3. Hash a file by a link and by its own path, an absent file and a folder.
 * 4. Change the file, create the absent one, and hash them again.
 *
 * @evidence contracts/testing.md#behavioral-verification The functions of the public entry read real files, through a view that lists each read.
 * @evidence contracts/testing.md#independent-expectations The names, keys and states are written out, and Node hashes the texts that the test wrote.
 * @evidence contracts/testing.md#distinguishing-cases A readable against an unreadable source, two spellings of one file, an absent file, a folder, and the states before and after a change.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over temporary files. No bundler and no compiler run.
 */
export function test_public_input_hashes_keep_their_released_answers(): void {
  const sources = {
    "main.ts": "export const main = 1;\n",
    "nested/inner.ts": "export const inner = 1;\n",
  };
  const sha256 = (text: string): string =>
    createHash("sha256").update(text).digest("hex");
  const root = TestProject.physicalPath(TestProject.createProject(sources));
  const reads: string[] = [];
  const observed = (refused?: string) => ({
    ...DEFAULT_FILESYSTEM_OPERATIONS,
    readFile: (file: string) => {
      reads.push(file);
      if (file === refused) throw new Error("refused by the test");
      return DEFAULT_FILESYSTEM_OPERATIONS.readFile(file);
    },
  });

  const ledger = new TestFailureLedger();
  for (const name of [
    "collectExternalInputHashes",
    "collectProjectInputHashSnapshot",
    "collectProjectInputHashes",
    "isWatchInputKeyBaseline",
  ] as const)
    ledger.row(`the public name ${name}`, () => {
      assert.equal(typeof api[name], "function");
    });

  const main = { "main.ts": sha256(sources["main.ts"]) };
  const whole = {
    ...main,
    "nested/inner.ts": sha256(sources["nested/inner.ts"]),
  };
  ledger.row("the sources of a project", () => {
    assert.deepEqual(api.collectProjectInputHashes(root), whole);
  });
  ledger.row("a source that cannot be read", () => {
    const filesystem = observed(path.join(root, "nested", "inner.ts"));
    assert.deepEqual(
      api.collectProjectInputHashes(root, undefined, filesystem),
      main,
    );
    assert.deepEqual(
      api.collectProjectInputHashSnapshot(root, undefined, filesystem),
      { complete: false, hashes: main },
      "only the snapshot tells that a source is absent",
    );
  });

  const folder = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-external-hashes-"),
  );
  const link = path.join(TestProject.tmpdir("ttsc-external-link-"), "link");
  fs.symlinkSync(
    folder,
    link,
    process.platform === "win32" ? "junction" : "dir",
  );
  const linked = path.join(link, "external.txt");
  const file = path.join(folder, "external.txt");
  const absent = path.join(folder, "absent.txt");
  const directory = sha256("ttsc:host-input:directory\0");
  const states = (): string[] => {
    reads.length = 0;
    const inputs = [linked, file, absent, folder];
    return Object.values(api.collectExternalInputHashes(inputs, observed()));
  };
  ledger.row("one entry for each input outside a project", () => {
    fs.writeFileSync(file, "one");
    assert.deepEqual(states(), [sha256("one"), "missing", directory]);
    assert.deepEqual(
      reads,
      [linked, absent, folder],
      "the first spelling of a file is the one that is read",
    );
  });
  ledger.row("the inputs after a change", () => {
    fs.writeFileSync(file, "two");
    fs.writeFileSync(absent, "appeared");
    assert.deepEqual(states(), [sha256("two"), sha256("appeared"), directory]);
  });
  ledger.throwIfFailed("the released input hash helpers");
}
