import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RuntimeEmitBundle } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeEmitBundle";

/**
 * Verifies a persistent emit document keeps raw bytes in the run bundle's own
 * layout, so it is restored by one copy or by verified extraction.
 *
 * The earlier document carried every output as base64 inside JSON inside JSON,
 * which each warm start parsed twice and decoded three times before writing the
 * same bytes back out (samchon/ttsc#1852).
 *
 * 1. Archive outputs with an owner annex and inspect the document.
 * 2. Restore it by copy and read through the run bundle. Reuse the parsed index on
 *    the same file and extract it as files.
 * 3. Refuse what cannot be trusted: an absent document, a damaged body, an
 *    occupied destination, and a map reference needing file lookup.
 * 4. Replace or rewrite an inspected document. Reject a new owner or output name
 *    even when the timestamp stays the same.
 *
 * @evidence contracts/testing.md#behavioral-verification The production archive, inspection, copy restore and extraction run over real files; restored bytes are read back through the run bundle and from disk, and a released descriptor lets the run directory be removed.
 * @evidence contracts/testing.md#independent-expectations Authored output texts, a non-UTF-8 byte sequence and the authored annex are the expected bytes; document size is compared with their summed lengths, which a text encoding would exceed.
 * @evidence contracts/testing.md#distinguishing-cases A bundleable document, one whose JavaScript names a map that is not its recorded sibling, an absent document, a flipped body byte, a replacement with a different record, a missing seed prerequisite and an existing destination file separate both restore forms and each refusal.
 * @evidence contracts/testing.md#execution-ownership The unit runner discovers this named export and calls the maintained owner over an owned temporary tree without a compiler or product host; finally removes the tree.
 */
export function test_runtimeemitbundle_documents_restore_by_copy_or_extraction(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-emit-document-"));
  try {
    const script = "exports.value = 7;\n//# sourceMappingURL=main.js.map";
    const map = '{"version":3,"sources":[],"names":[],"mappings":""}';
    const binary = Buffer.from([0xff, 0x00, 0xfe, 0x80, 0x0a]);
    const outputs: [string, Buffer][] = [
      [path.join("lib", "main.js"), Buffer.from(script)],
      [path.join("lib", "main.js.map"), Buffer.from(map)],
      ["data.bin", binary],
    ];
    const annex = JSON.stringify({ owner: "authored annex" });
    const document = path.join(root, "document.emit");
    RuntimeEmitBundle.archive(document, outputs, annex);
    assert.throws(
      () => RuntimeEmitBundle.archive(document, outputs, annex),
      { code: "EEXIST" },
      "an existing document is never replaced",
    );

    const inspected = RuntimeEmitBundle.inspect(document);
    assert.equal(inspected.annex, annex);
    assert.equal(inspected.bundleable, true);
    assert.deepEqual(
      inspected.names,
      outputs.map(([name]) => name),
    );
    const raw = outputs.reduce((sum, [, bytes]) => sum + bytes.length, 0);
    const size = fs.statSync(document).size;
    assert.ok(
      size > raw && size < raw + 1024,
      `raw bodies of ${raw} bytes stored in ${size}`,
    );

    // Copy: the run owns its bytes after the document is collected.
    const bundled = path.join(root, "bundled");
    fs.mkdirSync(bundled);
    assert.equal(RuntimeEmitBundle.restore(document, bundled, inspected), true);
    const run = RuntimeEmitBundle.open(bundled)!;
    assert.equal(run.read(path.join(bundled, "lib", "main.js")), script);
    assert.equal(run.read(path.join(bundled, "lib", "main.js.map")), map);
    assert.equal(run.read(path.join(bundled, "lib", "absent.js")), null);
    assert.equal(fs.existsSync(path.join(bundled, "lib", "main.js")), false);
    assert.throws(
      () => RuntimeEmitBundle.restore(document, bundled, inspected),
      { code: "EEXIST" },
      "an existing run artifact is never replaced",
    );
    // A shorter index shows which of the two serves (samchon/ttsc#2837).
    const shorter = {
      ...inspected.index,
      rows: new Map([["data.bin", inspected.index.rows.get("data.bin")!]]),
    };
    const own = ["lib/main.js"];
    for (const [label, index, expected] of [
      ["same file", shorter, []],
      ["another file", { ...shorter, ino: shorter.ino + 1n }, own],
      ["another device", { ...shorter, dev: shorter.dev + 1n }, own],
      ["another size", { ...shorter, size: shorter.size + 1n }, own],
    ] as const) {
      const directory = path.join(root, label);
      fs.mkdirSync(directory);
      RuntimeEmitBundle.restore(document, directory, { ...inspected, index });
      assert.deepEqual(
        RuntimeEmitBundle.shared(directory)!.outputs(),
        expected,
        label,
      );
    }
    // A descriptor serves the reads; releasing it frees the directory.
    RuntimeEmitBundle.release();
    fs.rmSync(bundled, { recursive: true });
    assert.equal(fs.existsSync(bundled), false);

    // Extraction: ordinary files, each verified against the index.
    const extracted = path.join(root, "extracted");
    fs.mkdirSync(extracted);
    const written: string[] = [];
    const relativeNames: string[] = [];
    assert.throws(
      () =>
        RuntimeEmitBundle.extract(document, extracted, written, annex, {
          required: "missing.tsbuildinfo",
          relativeNames,
        }),
      /missing required/,
    );
    assert.deepEqual(fs.readdirSync(extracted), []);
    RuntimeEmitBundle.extract(document, extracted, written, annex, {
      required: "data.bin",
      relativeNames,
    });
    assert.deepEqual(relativeNames, inspected.names);
    assert.deepEqual(
      written,
      outputs.map(([name]) => path.join(extracted, name)),
    );
    for (const [name, bytes] of outputs)
      assert.deepEqual(fs.readFileSync(path.join(extracted, name)), bytes);
    const occupied: string[] = [];
    assert.throws(
      () => RuntimeEmitBundle.extract(document, extracted, occupied),
      { code: "EEXIST" },
      "an existing output is never replaced",
    );
    assert.deepEqual(occupied, []);

    assert.throws(
      () => RuntimeEmitBundle.inspect(path.join(root, "missing.emit")),
      { code: "ENOENT" },
    );

    // A damaged body is never restored as an output.
    const damaged = path.join(root, "damaged.emit");
    const bytes = fs.readFileSync(document);
    bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 1;
    fs.writeFileSync(damaged, bytes);
    const partial = path.join(root, "partial");
    fs.mkdirSync(partial);
    assert.throws(
      () => RuntimeEmitBundle.extract(damaged, partial, []),
      /invalid runtime output bundle body/,
    );
    assert.equal(fs.existsSync(path.join(partial, "data.bin")), false);
    const copied = path.join(root, "copied");
    fs.mkdirSync(copied);
    assert.throws(
      () => RuntimeEmitBundle.restore(damaged, copied, inspected),
      /invalid runtime output bundle body/,
    );
    assert.equal(RuntimeEmitBundle.open(copied), undefined);

    // A concurrent publisher can swap in a fully valid bundle after inspection.
    const replacement = path.join(root, "replacement.emit");
    RuntimeEmitBundle.archive(
      replacement,
      [["other.js", Buffer.from("other")]],
      "another record",
    );
    fs.renameSync(replacement, document);
    const swapped = path.join(root, "swapped");
    fs.mkdirSync(swapped);
    assert.throws(
      () => RuntimeEmitBundle.restore(document, swapped, inspected),
      /another record/,
    );
    assert.equal(RuntimeEmitBundle.open(swapped), undefined);
    const rejected: string[] = [];
    assert.throws(
      () =>
        RuntimeEmitBundle.extract(document, swapped, rejected, inspected.annex),
      /another record/,
    );
    assert.deepEqual(rejected, []);
    assert.equal(fs.existsSync(path.join(swapped, "other.js")), false);

    // The owner changes beyond the first comparison buffer (#3104).
    const original = path.join(root, "original.emit");
    const revised = path.join(root, "revised.emit");
    const owner = "x".repeat(65536);
    RuntimeEmitBundle.archive(original, outputs, owner + "A");
    RuntimeEmitBundle.archive(revised, outputs, owner + "B");
    const stamp = new Date(1000);
    fs.utimesSync(original, stamp, stamp);
    const prior = RuntimeEmitBundle.inspect(original);
    fs.writeFileSync(original, fs.readFileSync(revised));
    fs.utimesSync(original, stamp, stamp);
    const after = fs.statSync(original, { bigint: true });
    assert.equal(after.ino, prior.index.ino);
    assert.equal(after.size, prior.index.size);
    assert.equal(after.mtimeNs, prior.index.mtimeNs);
    assert.throws(
      () => RuntimeEmitBundle.restore(original, swapped, prior),
      /another record/,
      "rewritten owner with identical timestamp",
    );
    assert.equal(RuntimeEmitBundle.open(swapped), undefined);
    assert.throws(
      () => RuntimeEmitBundle.extract(original, swapped, rejected, prior),
      /another record/,
    );
    assert.deepEqual(rejected, []);

    const renamed = path.join(root, "renamed.emit");
    const moved = outputs.slice();
    moved[2] = ["more.bin", binary];
    RuntimeEmitBundle.archive(renamed, moved, prior.annex);
    fs.writeFileSync(original, fs.readFileSync(renamed));
    fs.utimesSync(original, stamp, stamp);
    assert.equal(
      fs.statSync(original, { bigint: true }).size,
      prior.index.size,
    );
    assert.throws(
      () => RuntimeEmitBundle.extract(original, swapped, rejected, prior),
      /another output index/,
    );
    assert.deepEqual(rejected, []);

    // A map reference that is not the recorded sibling needs file lookup.
    const external = path.join(root, "external.emit");
    RuntimeEmitBundle.archive(
      external,
      [
        [
          "main.js",
          Buffer.from("exports.value = 7;\n//# sourceMappingURL=other.map"),
        ],
      ],
      annex,
    );
    assert.equal(RuntimeEmitBundle.inspect(external).bundleable, false);
  } finally {
    RuntimeEmitBundle.release();
    fs.rmSync(root, { recursive: true, force: true });
  }
}
