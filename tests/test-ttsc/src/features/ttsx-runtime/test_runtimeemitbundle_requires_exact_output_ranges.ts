import { TestFailureLedger } from "@ttsc/testing";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { RuntimeEmitBundle } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeEmitBundle";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that an index accounts for each output and each body byte once.
 *
 * 1. Write a checksummed index for two identical bytes and one empty output.
 * 2. Change coordinates, names or row fields while keeping the body length.
 * 3. Require both readers to refuse damaged rows before writing anything.
 * 4. Extract a legacy index without trusting its unchecked source map flag.
 *
 * @evidence contracts/testing.md#behavioral-verification The real index reader serves both the inspector and the extractor.
 * @evidence contracts/testing.md#independent-expectations The authored body contains two bytes. A byte at offset zero cannot also cover offset one.
 * @evidence contracts/testing.md#distinguishing-cases Identical hashes hide an overlap from body checks. Empty ranges, a gap, signed and fractional lengths, and repeated names distinguish the independent constraints.
 * @evidence contracts/testing.md#execution-ownership One temporary directory holds all documents and outputs. No runtime process starts.
 */
export function test_runtimeemitbundle_requires_exact_output_ranges(): void {
  const root = TestProject.tmpdir("ttsx-bundle-ranges-");
  const file = path.join(root, "outputs");
  const hash = (bytes: string | Buffer) =>
    crypto.createHash("sha256").update(bytes).digest("hex");
  const body = Buffer.from("xx");
  const writeRows = (rows: unknown): void => {
    const payload = JSON.stringify(rows);
    const metadata = Buffer.from(
      JSON.stringify({
        payload,
        hash: hash(payload),
        annex: "owner",
        annexHash: hash("owner"),
        bundleable: true,
      }),
    );
    const header = Buffer.alloc(12);
    header.write("TTSCBND2");
    header.writeUInt32LE(metadata.length, 8);
    fs.writeFileSync(file, Buffer.concat([header, metadata, body]));
  };
  const write = (rows: [string, number, number][]): void =>
    writeRows(
      rows.map(([name, offset, size]) => [
        name,
        offset,
        size,
        hash(body.subarray(offset, offset + size)),
      ]),
    );
  const ledger = new TestFailureLedger();
  write([
    ["a", 0, 1],
    ["empty", 1, 0],
    ["b", 1, 1],
  ]);
  assert.deepEqual(RuntimeEmitBundle.inspect(file).names, ["a", "empty", "b"]);
  const cases: Record<string, [string, number, number][]> = {
    overlap: [
      ["a", 0, 1],
      ["b", 0, 1],
    ],
    gap: [
      ["a", 0, 1],
      ["b", 2, 1],
    ],
    negative: [
      ["a", 0, -1],
      ["b", -1, 3],
    ],
    fractional: [
      ["a", 0, 0.5],
      ["b", 0.5, 1.5],
    ],
    duplicate: [
      ["a", 0, 1],
      ["a", 1, 1],
    ],
  };
  for (const [label, rows] of Object.entries(cases)) {
    write(rows);
    const run = path.join(root, label);
    fs.mkdirSync(run);
    ledger.row(label + " inspection", () =>
      assert.throws(() => RuntimeEmitBundle.inspect(file), /bundle population/),
    );
    ledger.row(label + " extraction", () => {
      const restored: string[] = [];
      assert.throws(
        () => RuntimeEmitBundle.extract(file, run, restored),
        /bundle population/,
      );
      assert.deepEqual(restored, []);
      assert.deepEqual(fs.readdirSync(run), []);
    });
  }
  ledger.throwIfFailed("invalid output layout survived its index checksum");

  const digest = hash("xx");
  for (const [label, row] of [
    ["missing digest", ["a.js", 0, 2]],
    ["extra field", ["a.js", 0, 2, digest, 0]],
    ["short digest", ["a.js", 0, 2, "00"]],
    ["nonhex digest", ["a.js", 0, 2, "z".repeat(64)]],
    ["NUL", ["a\0.js", 0, 2, digest]],
    ["directory", ["a" + path.sep, 0, 2, digest]],
  ] as const) {
    writeRows([row]);
    ledger.row(label, () =>
      assert.throws(() => RuntimeEmitBundle.inspect(file), /bundle population/),
    );
  }
  const rows = [["a.js", 0, 2, digest]];
  for (const population of [
    null,
    {},
    { rows: {} },
    { rows },
    { rows, selfMapped: 1 },
  ])
    ledger.row(JSON.stringify(population), () => {
      writeRows(population);
      assert.throws(() => RuntimeEmitBundle.inspect(file), /bundle population/);
    });
  writeRows({ rows, selfMapped: true });
  assert.equal(RuntimeEmitBundle.inspect(file).bundleable, true);
  ledger.throwIfFailed("malformed output rows reached inspection");

  const legacy = path.join(root, "legacy");
  writeRows([["old.js", 0, 2, hash("x")]]);
  assert.throws(
    () => RuntimeEmitBundle.extract(file, legacy, []),
    /invalid runtime output bundle body/,
  );
  assert.equal(fs.existsSync(legacy), false);
  write([["old.js", 0, 2]]);
  assert.equal(RuntimeEmitBundle.inspect(file).bundleable, false);
  RuntimeEmitBundle.extract(file, legacy, []);
  assert.equal(fs.readFileSync(path.join(legacy, "old.js"), "utf8"), "xx");
  write([
    [path.join("dir", "out.js"), 0, 2],
    ["dir", 2, 0],
  ]);
  assert.throws(() => RuntimeEmitBundle.inspect(file), /bundle population/);
}
