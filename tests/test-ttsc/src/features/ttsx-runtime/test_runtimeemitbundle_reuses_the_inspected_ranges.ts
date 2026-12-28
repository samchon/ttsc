import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeEmitBundle } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeEmitBundle";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies delivery consults the range index that inspection validated (#3100).
 *
 * 1. Archive many outputs and count queries on the supplied index.
 * 2. Touch the cache age and restore a link. Read two outputs and a miss.
 * 3. Extract from the same inspection and check the required-name lookup.
 * 4. Hand over an index that tells of another file, which is read again.
 *
 * @evidence contracts/testing.md#behavioral-verification A forwarding view of the unit's inspected rows counts real lookup operations during delivery and extraction.
 * @evidence contracts/testing.md#independent-expectations The unit supplies numbered bytes and names. A requested file and a missing file each require one lookup.
 * @evidence contracts/testing.md#distinguishing-cases A linked run uses the same index. Extraction tests membership separately from byte reads.
 * @evidence contracts/testing.md#execution-ownership Real files and a forwarding view belong only to the unit. No process starts.
 */
export function test_runtimeemitbundle_reuses_the_inspected_ranges(): void {
  const root = TestProject.tmpdir("ttsx-index-reuse-");
  const file = path.join(root, "document");
  const run = path.join(root, "run");
  fs.mkdirSync(run);
  const outputs = Array.from({ length: 256 }, (_, i): [string, Buffer] => [
    `m${i}.js`,
    Buffer.from(String(i)),
  ]);
  assert.ok(RuntimeEmitBundle.archive(file, outputs, "owner"));
  const inspected = RuntimeEmitBundle.inspect(file);
  fs.utimesSync(file, new Date(1000), new Date(1000));
  const asked: string[] = [];
  const rows = new Proxy(inspected.index.rows, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (key === "get" || key === "has")
        return (name: string) => {
          asked.push(`${key} ${name}`);
          return value.call(target, name);
        };
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const index = { ...inspected.index, rows };
  const document = { ...inspected, index };
  try {
    assert.ok(RuntimeEmitBundle.restore(file, run, document));
    const bundle = RuntimeEmitBundle.shared(run)!;
    assert.equal(bundle.read(path.join(run, "m255.js")), "255");
    assert.equal(bundle.read(path.join(run, "missing.js")), null);
    assert.equal(bundle.read(path.join(run, "m0.js")), "0");
    assert.deepEqual(
      asked,
      ["get m255.js", "get missing.js", "get m0.js"],
      "delivery rebuilt the inspected index",
    );
    asked.length = 0;
    const extracted = path.join(root, "extracted");
    const written: string[] = [];
    RuntimeEmitBundle.extract(file, extracted, written, document, {
      required: "m255.js",
      relativeNames: [],
    });
    assert.deepEqual(asked, ["has m255.js"]);
    assert.equal(written.length, 256);
    assert.equal(fs.readFileSync(written[255]!, "utf8"), "255");

    // A shorter index shows which of the two serves (samchon/ttsc#2837).
    const shorter = {
      ...inspected.index,
      rows: new Map([["m0.js", inspected.index.rows.get("m0.js")!]]),
    };
    for (const [label, index, count] of [
      ["same file", shorter, 1],
      ["another file", { ...shorter, ino: shorter.ino + 1n }, 256],
      ["another device", { ...shorter, dev: shorter.dev + 1n }, 256],
      ["another size", { ...shorter, size: shorter.size + 1n }, 256],
    ] as const) {
      const directory = path.join(root, label);
      fs.mkdirSync(directory);
      RuntimeEmitBundle.restore(file, directory, { ...inspected, index });
      assert.equal(
        RuntimeEmitBundle.shared(directory)!.outputs().length,
        count,
        label,
      );
    }
  } finally {
    RuntimeEmitBundle.release();
  }
}
