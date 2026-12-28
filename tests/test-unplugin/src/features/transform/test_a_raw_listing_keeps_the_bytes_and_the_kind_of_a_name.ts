import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a raw listing gives each name as its bytes and each entry as its own
 * kind, not as the kind of what it leads to.
 *
 * A native plugin hashes the names as bytes. A name that was turned into text,
 * or a link that is told as a folder, gives another digest than the plugin
 * recorded.
 *
 * 1. List a file, a folder and a link to a folder.
 * 2. List a file whose name is no text, where the system keeps such a name.
 *
 * @evidence contracts/testing.md#behavioral-verification The view that a cache creates by default lists real folders.
 * @evidence contracts/testing.md#independent-expectations The test created each entry, so it knows the bytes and the kinds. Node's own listing tells whether the system kept the name that is no text.
 * @evidence contracts/testing.md#distinguishing-cases The three kinds of entry, and a name of text against one of other bytes.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary folder. Linux keeps every byte of a name, so it always checks the last row; the other systems check it when they keep the name.
 */
export function test_a_raw_listing_keeps_the_bytes_and_the_kind_of_a_name(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-raw-names-"));
  TestProject.writeFiles(root, {
    "entries/file": "",
    "entries/folder/kept": "",
  });
  const entries = path.join(root, "entries");
  fs.symlinkSync(
    path.join(entries, "folder"),
    path.join(entries, "link"),
    process.platform === "win32" ? "junction" : "dir",
  );
  const view = transformFilesystem(createTtscTransformCache());
  const list = () =>
    view.readdirRaw!(entries).map((entry) => ({
      name: entry.name,
      kinds: [entry.isFile(), entry.isDirectory(), entry.isSymbolicLink()],
    }));
  const ledger = new TestFailureLedger();
  ledger.row("names of text", () =>
    assert.deepEqual(
      list().sort((left, right) => Buffer.compare(left.name, right.name)),
      [
        { name: Buffer.from("file"), kinds: [true, false, false] },
        { name: Buffer.from("folder"), kinds: [false, true, false] },
        { name: Buffer.from("link"), kinds: [false, false, true] },
      ],
    ),
  );
  ledger.row("a name of other bytes", () => {
    const name = Buffer.from([0xff, 0x78]);
    const location = Buffer.concat([Buffer.from(entries + path.sep), name]);
    try {
      fs.writeFileSync(location, "", { flag: "wx" });
    } catch (error) {
      // Linux names are bytes. Other systems may refuse this one.
      if (process.platform === "linux" || fs.existsSync(location)) throw error;
      return;
    }
    const kept = fs
      .readdirSync(entries, { encoding: "buffer" })
      .some((listed) => listed.equals(name));
    if (process.platform === "linux") assert.equal(kept, true);
    if (kept)
      assert.deepEqual(list().find((entry) => entry.name.equals(name))?.kinds, [
        true,
        false,
        false,
      ]);
  });
  ledger.throwIfFailed("the raw listing of a folder");
}
