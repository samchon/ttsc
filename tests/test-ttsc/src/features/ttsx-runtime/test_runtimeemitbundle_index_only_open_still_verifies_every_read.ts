import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RuntimeEmitBundle } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeEmitBundle";
import { placeRunBundle } from "../../internal/placeRunBundle";

/**
 * Verifies that opening a run's artifact by its index alone serves no byte it
 * has not verified, and leaves whole admission intact.
 *
 * Every process serving a warm run hashed every body of the artifact when it
 * opened it, then hashed each body again as it read it, although the run's
 * launcher had already admitted the artifact whole.
 *
 * 1. Write an artifact of two outputs, then change one byte of the second body
 *    without changing its length. Open it by its index: the first output reads,
 *    and the changed one fails its read.
 * 2. Ask for whole admission afterwards: it still hashes every body and refuses
 *    the artifact, as a direct open does.
 * 3. Damage the index itself and observe the index-only opener refuse it.
 * 4. Admit a whole artifact, read one output and change the other in place: its
 *    later read must fail, since no opener keeps a body in memory. The same
 *    holds for an artifact that lost its last byte, which no opener admits
 *    then.
 *
 * @evidence contracts/testing.md#behavioral-verification The maintained writer, openers and reader run against a native artifact the test damages at chosen bytes.
 * @evidence contracts/testing.md#independent-expectations The authored output texts and the one-byte change determine which read succeeds and which fails, without reading the artifact format through the code under test.
 * @evidence contracts/testing.md#distinguishing-cases An intact body, a changed body, whole admission after an index-only open, a damaged index and a body changed after admission separate body verification at read, whole validation, index validation and retention.
 * @evidence contracts/testing.md#execution-ownership The named test-ttsc unit owns its temporary artifacts, releases read descriptors before removal, and runs no compiler or child process.
 */
export function test_runtimeemitbundle_index_only_open_still_verifies_every_read(): void {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-bundle-index-")),
  );
  try {
    const first = "exports.first = 'intact body';\n";
    const second = "exports.second = 'changed body';\n";
    const write = (name: string): string => {
      const directory = path.join(root, name);
      fs.mkdirSync(directory);
      assert.equal(
        placeRunBundle(directory, [
          ["first.js", first],
          ["second.js", second],
        ]),
        true,
      );
      return directory;
    };
    const damage = (directory: string, text: string, replacement: string) => {
      const file = path.join(directory, RuntimeEmitBundle.filename);
      const bytes = fs.readFileSync(file);
      const at = bytes.indexOf(text);
      assert.notEqual(at, -1);
      Buffer.from(replacement).copy(bytes, at);
      fs.writeFileSync(file, bytes);
    };

    const body = write("body");
    damage(body, "changed body", "CHANGED BODY");
    // Another process opens it: this one placed the artifact and knows it by
    // stamps, which a change within one tick of the clock leaves alone.
    RuntimeEmitBundle.release();
    const indexed = RuntimeEmitBundle.indexed(body);
    assert.ok(indexed !== undefined);
    assert.deepEqual(indexed.outputs(), ["first.js", "second.js"]);
    assert.equal(indexed.read(path.join(body, "first.js")), first);
    assert.throws(
      () => indexed.read(path.join(body, "second.js")),
      /runtime output bundle changed/,
    );
    assert.throws(
      () => RuntimeEmitBundle.shared(body),
      /invalid runtime output bundle body/,
    );
    assert.throws(
      () => RuntimeEmitBundle.open(body),
      /invalid runtime output bundle body/,
    );

    const index = write("index");
    damage(index, "second.js", "SECOND.JS");
    RuntimeEmitBundle.release();
    assert.throws(
      () => RuntimeEmitBundle.indexed(index),
      /invalid runtime output bundle checksum/,
    );

    const admitted = write("admitted");
    const opened = RuntimeEmitBundle.open(admitted);
    assert.ok(opened !== undefined);
    assert.equal(opened.read(path.join(admitted, "first.js")), first);
    damage(admitted, "changed body", "CHANGED BODY");
    assert.throws(
      () => opened.read(path.join(admitted, "second.js")),
      /runtime output bundle changed/,
      "an unread body is not held",
    );

    const cut = write("cut");
    const artifact = path.join(cut, RuntimeEmitBundle.filename);
    const reader = RuntimeEmitBundle.open(cut)!;
    fs.truncateSync(artifact, fs.statSync(artifact).size - 1);
    assert.throws(() => reader.read(path.join(cut, "second.js")));
    assert.throws(() => RuntimeEmitBundle.open(cut));
    fs.writeFileSync(artifact, "invalid bundle");
    assert.throws(() => RuntimeEmitBundle.open(cut));
  } finally {
    RuntimeEmitBundle.release();
    fs.rmSync(root, { recursive: true });
  }
}
