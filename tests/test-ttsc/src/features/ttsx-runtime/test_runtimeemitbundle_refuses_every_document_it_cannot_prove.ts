import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeEmitBundle } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeEmitBundle";
import { TestProject } from "../../../../utils/src/TestProject";
import { placeRunBundle } from "../../internal/placeRunBundle";

/**
 * Verifies each check of a stored output bundle by the one document that only
 * this check refuses.
 *
 * Faults planted in these checks survived every case (samchon/ttsc#2780).
 *
 * 1. Name one output outside the root, or by a second spelling of its name.
 * 2. Change the owner text, drop it, and add or cut one byte of the file.
 * 3. Alter only the flag of a script with a foreign map, and change an opened
 *    artifact.
 * 4. Extract from a directory, and open a root that no system can resolve.
 *
 * @evidence contracts/testing.md#behavioral-verification The maintained archive, inspection, extraction and openers run over real files, and each refusal is read from their answer.
 * @evidence contracts/testing.md#independent-expectations Authored names and one changed byte decide each row; no row reads the index through the code under test.
 * @evidence contracts/testing.md#distinguishing-cases Every row differs from an accepted document in one property, and an accepted name stands beside the refused ones.
 * @evidence contracts/testing.md#execution-ownership TestProject owns the temporary tree; descriptors are released before the case ends, and no compiler or process runs.
 */
export function test_runtimeemitbundle_refuses_every_document_it_cannot_prove(): void {
  const root = fs.realpathSync.native(TestProject.tmpdir("bundle-refusals-"));
  const document = path.join(root, "document.emit");
  const store = (...outputs: [string, string][]): void => {
    fs.rmSync(document, { force: true });
    RuntimeEmitBundle.archive(
      document,
      outputs.map(([name, text]) => [name, Buffer.from(text)]),
      "owner text",
    );
  };
  try {
    const nested = path.join("lib", "main.js");
    store([nested, "1"]);
    assert.deepEqual(RuntimeEmitBundle.inspect(document).names, [nested]);
    for (const name of [
      "",
      ".",
      "..",
      path.join("..", "escaped.js"),
      path.join(root, "absolute.js"),
      "lib/../main.js",
    ]) {
      store([name, "1"]);
      assert.throws(
        () => RuntimeEmitBundle.inspect(document),
        /bundle population/,
        JSON.stringify(name),
      );
    }
    const run = path.join(root, "run");
    fs.mkdirSync(run);
    store([path.join("..", "escaped.js"), "1"]);
    assert.throws(() => RuntimeEmitBundle.extract(document, run, []));
    assert.equal(fs.existsSync(path.join(root, "escaped.js")), false);

    const edited = (edit: (bytes: Buffer) => Buffer): void => {
      store(["main.js", "body"]);
      fs.writeFileSync(document, edit(fs.readFileSync(document)));
    };
    const replaced =
      (from: string, to: string) =>
      (bytes: Buffer): Buffer => {
        const at = bytes.indexOf(from);
        assert.notEqual(at, -1);
        Buffer.from(to).copy(bytes, at);
        return bytes;
      };
    for (const [label, edit, refusal] of [
      ["owner text", replaced("owner text", "OTHER TEXT"), /checksum/],
      ["no owner text", replaced('"annex":', '"other":'), /checksum/],
      [
        "one byte more",
        (bytes: Buffer) => Buffer.concat([bytes, Buffer.from("!")]),
        /bundle population/,
      ],
      [
        "one byte less",
        (bytes: Buffer) => bytes.subarray(0, -1),
        /bundle population/,
      ],
    ] as const) {
      edited(edit);
      assert.throws(() => RuntimeEmitBundle.inspect(document), refusal, label);
    }

    store(["main.js", "body;\n//# sourceMappingURL=other.map"]);
    const changedFlag = replaced("false", "true ")(fs.readFileSync(document));
    fs.writeFileSync(document, changedFlag);
    assert.throws(
      () => RuntimeEmitBundle.inspect(document),
      /checksum/,
      "changed source map ownership",
    );
    assert.throws(
      () => RuntimeEmitBundle.extract(document, run, []),
      /checksum/,
    );
    assert.deepEqual(fs.readdirSync(run), []);

    const changed = path.join(root, "changed");
    fs.mkdirSync(changed);
    assert.equal(placeRunBundle(changed, [["main.js", "body"]]), true);
    assert.ok(RuntimeEmitBundle.shared(changed) !== undefined);
    fs.appendFileSync(path.join(changed, RuntimeEmitBundle.filename), "!");
    assert.throws(
      () => RuntimeEmitBundle.shared(changed),
      /bundle population/,
      "an index answers only for the file it was read from",
    );

    const empty = path.join(root, "empty");
    fs.mkdirSync(empty);
    assert.throws(
      () => RuntimeEmitBundle.extract(run, empty, []),
      /invalid runtime output bundle file/,
      "a directory is no document",
    );
    assert.deepEqual(fs.readdirSync(empty), []);
    assert.throws(
      () => RuntimeEmitBundle.open(path.join(root, "a\0b")),
      /null bytes/,
      "only an absent artifact means that the outputs are ordinary files",
    );
  } finally {
    RuntimeEmitBundle.release();
  }
}
