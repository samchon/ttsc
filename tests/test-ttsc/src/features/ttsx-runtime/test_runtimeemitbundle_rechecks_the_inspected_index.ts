import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeEmitBundle } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeEmitBundle";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a restore that opens a replacement still uses the inspected outputs.
 *
 * 1. Inspect a script and write a new document under the same owner.
 * 2. Refuse a changed name and changed bytes before delivering either.
 * 3. Restore an identical copy through both delivery paths.
 * 4. Write another owner or name into the inspected file with its old size and
 *    time, then rename a foreign document over it, and refuse each.
 *
 * @evidence contracts/testing.md#behavioral-verification Inspection, bundle restoration and extraction operate on independent files under one owner.
 * @evidence contracts/testing.md#independent-expectations The script name and bytes are literal inputs. Only an exact copy should be delivered.
 * @evidence contracts/testing.md#distinguishing-cases Different names with equal bytes and different bytes under the same name both carry valid checksums and the same annex. A new file, a rewritten one and a replaced one differ in what a file system tells about them.
 * @evidence contracts/testing.md#execution-ownership The unit owns all files and releases retained bundle handles without executing a program.
 */
export function test_runtimeemitbundle_rechecks_the_inspected_index(): void {
  const root = TestProject.tmpdir("ttsx-bundle-replacement-");
  const write = (label: string, name: string, body: string) => {
    const file = path.join(root, label);
    RuntimeEmitBundle.archive(file, [[name, Buffer.from(body)]], "owner");
    return file;
  };
  const original = write("original", "a.js", "one");
  const inspected = RuntimeEmitBundle.inspect(original);
  const run = path.join(root, "run");
  fs.mkdirSync(run);
  try {
    for (const file of [
      write("renamed", "b.js", "one"),
      write("changed", "a.js", "two"),
    ]) {
      assert.throws(
        () => RuntimeEmitBundle.restore(file, run, inspected),
        /another output index/,
        "replacement index under the same owner",
      );
      const written: string[] = [];
      assert.throws(
        () => RuntimeEmitBundle.extract(file, run, written, inspected),
        /another output index/,
      );
      assert.deepEqual(written, []);
      assert.deepEqual(fs.readdirSync(run), []);
    }

    const copy = path.join(root, "copy");
    fs.copyFileSync(original, copy);
    assert.throws(
      () =>
        RuntimeEmitBundle.restore(copy, run, {
          ...inspected,
          bundleable: false,
        }),
      /another output index/,
    );
    assert.equal(RuntimeEmitBundle.restore(copy, run, inspected), true);
    const script = path.join(run, "a.js");
    assert.equal(RuntimeEmitBundle.shared(run)?.read(script), "one");
    const extracted = path.join(root, "extracted");
    RuntimeEmitBundle.extract(copy, extracted, [], inspected);
    assert.equal(fs.readFileSync(path.join(extracted, "a.js"), "utf8"), "one");

    // A publisher can swap in a whole document of another owner, or write one
    // into the same file with the same size and time. The owners differ beyond
    // the first comparison buffer (#3104).
    const target = path.join(root, "target");
    fs.mkdirSync(target);
    const owner = "x".repeat(65536);
    const stamp = new Date(1000);
    const place = (file: string, annex: string, name = "a.js"): string => {
      RuntimeEmitBundle.archive(file, [[name, Buffer.from("one")]], annex);
      return file;
    };
    const document = place(path.join(root, "document"), owner + "A");
    fs.utimesSync(document, stamp, stamp);
    const prior = RuntimeEmitBundle.inspect(document);
    const refuse = (refusal: RegExp): void => {
      const written: string[] = [];
      assert.throws(
        () => RuntimeEmitBundle.restore(document, target, prior),
        refusal,
      );
      assert.throws(
        () => RuntimeEmitBundle.extract(document, target, written, prior),
        refusal,
      );
      assert.deepEqual(written, []);
      assert.deepEqual(fs.readdirSync(target), []);
    };
    for (const [other, refusal] of [
      [place(path.join(root, "owner"), owner + "B"), /another record/],
      [
        place(path.join(root, "name"), owner + "A", "b.js"),
        /another output index/,
      ],
    ] as const) {
      fs.writeFileSync(document, fs.readFileSync(other));
      fs.utimesSync(document, stamp, stamp);
      const after = fs.statSync(document, { bigint: true });
      assert.deepEqual(
        [after.ino, after.size, after.mtimeNs],
        [prior.index.ino, prior.index.size, prior.index.mtimeNs],
      );
      refuse(refusal);
    }
    fs.renameSync(place(path.join(root, "swapped"), "another"), document);
    refuse(/another record/);
    assert.throws(
      () => RuntimeEmitBundle.extract(document, target, [], prior.annex),
      /another record/,
    );
    assert.deepEqual(fs.readdirSync(target), []);
  } finally {
    RuntimeEmitBundle.release();
  }
}
