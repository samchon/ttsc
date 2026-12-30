import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";

import { TtscGraphMemory } from "../../../../packages/graph/src/model/TtscGraphMemory";
import { TtscGraphSourceReader } from "../../../../packages/graph/src/model/TtscGraphSourceReader";
import type { ITtscGraphDump } from "../../../../packages/graph/src/structures/ITtscGraphDump";

const digest = (value: string | Buffer): string =>
  createHash("sha256").update(value).digest("hex");

/**
 * Verifies the graph source reader returns one immutable checker-identical
 * snapshot per file and caches both success and failure.
 *
 * A request-only line cache reduces repeated `readFileSync` calls but can still
 * mix graph facts with bytes written after the native snapshot. It is also
 * unsound for a source-preamble project: the disk digest can match even though
 * the checker resolved augmented text. The reader must prove the bytes it read
 * against `diskDigest`, then prove its decoded text against `checkerDigest` and
 * freeze that adjudication for the lifetime of its `TtscGraphMemory` snapshot.
 *
 * 1. Read one checker-identical file twice and assert one physical read plus an
 *    immutable, reused line array.
 * 2. Mutate a file and re-encode another after provenance capture, asserting text
 *    and raw-byte mismatches are rejected and cached. Model preamble, virtual,
 *    capability, and I/O failures, asserting none can be presented as checker
 *    text or retried.
 * 3. Advance a reader by an edited, a deleted and a new source, and require each
 *    generation to answer from its own witnesses and its own reading. A
 *    producer whose capabilities changed gets no advanced reader.
 * 4. Build the minimal synthetic memory used by internal resolver tests and assert
 *    an absent provenance manifest fails closed without crashing.
 *
 * @evidence contracts/testing.md#behavioral-verification TtscGraphSourceReader asserts immutable reused lines, single physical reads and stable absence after digest, capability or I/O failures; synthetic memory also fails closed.
 * @evidence contracts/testing.md#independent-expectations Independent SHA-256 witnesses describe fixture bytes captured before mutation; raw-byte and decoded checker text must both match that generation.
 * @evidence contracts/testing.md#distinguishing-cases Stable and sibling sources contrast post-capture edits, BOM re-encoding, injected preambles, missing capabilities, virtual sources, I/O failure, absent provenance and two generations that differ by an edited, a deleted and a new source.
 * @evidence contracts/testing.md#execution-ownership The named exported src/features entry executes authored operations through the unit loader; no installed consumer, native build or product host is used.
 */
export async function test_ttscgraph_source_reader_enforces_snapshot_identity_once(): Promise<void> {
  const Reader = TtscGraphSourceReader;

  const stable = "export const stable = 1;\n";
  let stableReads = 0;
  const stableReader = new Reader(
    "C:/project",
    {
      capabilities: ["sourceDigests", "diskDigests"],
      sources: [
        {
          file: "src/stable.ts",
          checkerDigest: digest(stable),
          diskDigest: digest(Buffer.from(stable, "utf8")),
        },
      ],
    },
    () => {
      stableReads++;
      return Buffer.from(stable, "utf8");
    },
  );
  const first = stableReader.lines("src/stable.ts");
  const second = stableReader.lines("src/stable.ts");
  assert.deepEqual(first, ["export const stable = 1;", ""]);
  assert.strictEqual(second, first, "the immutable snapshot array is reused");
  assert.strictEqual(stableReader.lines("src\\stable.ts"), first);
  assert.equal(stableReads, 1, "a successful file is read once per snapshot");
  assert.ok(Object.isFrozen(first), "cached source lines are immutable");

  const sibling = "export const sibling = true;\n";
  let siblingPath = "";
  const siblingReader = new Reader(
    "/checkout/app",
    {
      capabilities: ["sourceDigests", "diskDigests"],
      sources: [
        {
          file: "..\\shared\\sibling.ts",
          checkerDigest: digest(sibling),
          diskDigest: digest(Buffer.from(sibling, "utf8")),
        },
      ],
    },
    (file) => {
      siblingPath = file;
      return Buffer.from(sibling, "utf8");
    },
  );
  assert.deepEqual(siblingReader.lines("../shared/sibling.ts"), [
    "export const sibling = true;",
    "",
  ]);
  assert.equal(
    siblingPath,
    path.resolve("/checkout/app", "../shared/sibling.ts"),
    "sibling coordinates resolve against the project locator",
  );

  const before = "export const before = 1;\n";
  let current = "export const after = 2;\n";
  let mutationReads = 0;
  const mutatedReader = new Reader(
    "C:/project",
    {
      capabilities: ["sourceDigests", "diskDigests"],
      sources: [
        {
          file: "src/mutated.ts",
          checkerDigest: digest(before),
          diskDigest: digest(Buffer.from(before, "utf8")),
        },
      ],
    },
    () => {
      mutationReads++;
      return Buffer.from(current, "utf8");
    },
  );
  assert.equal(
    mutatedReader.lines("src/mutated.ts"),
    undefined,
    "post-snapshot bytes cannot be mixed with the older graph",
  );
  current = before;
  assert.equal(
    mutatedReader.lines("src/mutated.ts"),
    undefined,
    "a failed snapshot adjudication is stable, not timing-dependent",
  );
  assert.equal(mutationReads, 1, "digest mismatches are cached as failures");

  const reencoded = "export const reencoded = true;\n";
  let reencodedReads = 0;
  const reencodedReader = new Reader(
    "C:/project",
    {
      capabilities: ["sourceDigests", "diskDigests"],
      sources: [
        {
          file: "src/reencoded.ts",
          checkerDigest: digest(reencoded),
          diskDigest: digest(Buffer.from(reencoded, "utf8")),
        },
      ],
    },
    () => {
      reencodedReads++;
      return Buffer.concat([
        Buffer.from([0xef, 0xbb, 0xbf]),
        Buffer.from(reencoded, "utf8"),
      ]);
    },
  );
  assert.equal(
    reencodedReader.lines("src/reencoded.ts"),
    undefined,
    "same decoded text with different raw bytes is not this snapshot",
  );
  assert.equal(reencodedReads, 1, "raw-byte mismatches are not retried");

  const disk = "export const disk = true;\n";
  const checker = "declare const injected: number;\n" + disk;
  let preambleReads = 0;
  const preambleReader = new Reader(
    "C:/project",
    {
      capabilities: ["sourceDigests", "diskDigests"],
      sources: [
        {
          file: "src/preamble.ts",
          checkerDigest: digest(checker),
          diskDigest: digest(Buffer.from(disk, "utf8")),
        },
      ],
    },
    () => {
      preambleReads++;
      return Buffer.from(disk, "utf8");
    },
  );
  assert.equal(
    preambleReader.lines("src/preamble.ts"),
    undefined,
    "disk-identical preamble sources are not checker-identical sources",
  );
  assert.equal(preambleReads, 1);

  // Both digests are valid here, so only the missing capability can refuse.
  for (const capability of ["sourceDigests", "diskDigests"]) {
    let reads = 0;
    const reader = new Reader(
      "C:/project",
      {
        capabilities: [capability],
        sources: [
          {
            file: "src/missing.ts",
            checkerDigest: digest("missing"),
            diskDigest: digest("missing"),
          },
        ],
      },
      () => {
        reads++;
        return Buffer.from("missing", "utf8");
      },
    );
    assert.equal(
      reader.lines("src/missing.ts"),
      undefined,
      `a snapshot with ${capability} alone stays conservative`,
    );
    assert.equal(reads, 0, "a missing capability fails closed before disk I/O");
  }

  let virtualReads = 0;
  const virtualReader = new Reader(
    "C:/project",
    {
      capabilities: ["sourceDigests", "diskDigests"],
      sources: [
        {
          file: "bundled:///lib.d.ts",
          checkerDigest: digest("declare const bundled: true;\n"),
          diskDigest: "",
        },
      ],
    },
    () => {
      virtualReads++;
      return Buffer.from("declare const bundled: true;\n", "utf8");
    },
  );
  assert.equal(
    virtualReader.lines("bundled:///lib.d.ts"),
    undefined,
    "virtual sources without a disk digest remain unverifiable",
  );
  assert.equal(
    virtualReads,
    0,
    "an empty disk digest fails closed before disk I/O",
  );

  let failureReads = 0;
  const failureReader = new Reader(
    "C:/project",
    {
      capabilities: ["sourceDigests", "diskDigests"],
      sources: [
        {
          file: "src/missing.ts",
          checkerDigest: digest("missing"),
          diskDigest: digest(Buffer.from("missing", "utf8")),
        },
      ],
    },
    () => {
      failureReads++;
      throw new Error("missing");
    },
  );
  assert.equal(failureReader.lines("src/missing.ts"), undefined);
  assert.equal(failureReader.lines("src/missing.ts"), undefined);
  assert.equal(failureReads, 1, "I/O failures are cached per snapshot");

  let absentReads = 0;
  const absentReader = new Reader("C:/project", undefined, () => {
    absentReads++;
    return Buffer.from(stable, "utf8");
  });
  assert.equal(absentReader.lines("src/stable.ts"), undefined);
  assert.equal(
    absentReads,
    0,
    "synthetic graph memories without provenance fail closed before disk I/O",
  );

  // The reader of the next generation: one source edited, one deleted, one new.
  const both = ["sourceDigests", "diskDigests"];
  const witness = (file: string, text: string) => ({
    file,
    checkerDigest: digest(text),
    diskDigest: digest(text),
  });
  const texts = new Map([
    ["kept.ts", "kept"],
    ["edited.ts", "before"],
    ["gone.ts", "gone"],
  ]);
  const opened: string[] = [];
  const earlier = new Reader(
    "/project",
    {
      capabilities: both,
      sources: [...texts].map(([file, text]) => witness(file, text)),
    },
    (file) => {
      opened.push(path.basename(file));
      return Buffer.from(texts.get(path.basename(file))!, "utf8");
    },
  );
  assert.deepEqual(earlier.lines("edited.ts"), ["before"]);
  texts.set("edited.ts", "after").set("new.ts", "new");
  const later = earlier.advance(
    both,
    [witness("edited.ts", "before"), witness("gone.ts", "gone")],
    [witness("edited.ts", "after"), witness("new.ts", "new")],
  )!;
  assert.deepEqual(
    ["kept.ts", "edited.ts", "gone.ts", "new.ts"].map((file) => [
      later.lines(file),
      earlier.lines(file),
    ]),
    [
      [["kept"], ["kept"]],
      [["after"], ["before"]],
      [undefined, ["gone"]],
      [["new"], undefined],
    ],
    "each generation answers from its own witnesses",
  );
  assert.deepEqual(
    opened,
    ["edited.ts", "kept.ts", "kept.ts", "edited.ts", "gone.ts", "new.ts"],
    "what one generation read is not another's answer",
  );
  assert.equal(earlier.advance(["sourceDigests"], [], []), undefined);
  assert.equal(absentReader.advance(both, [], []), undefined);
  assert.equal(
    absentReader.advance([], [], [witness("new.ts", "new")])!.lines("new.ts"),
    undefined,
    "a producer without witnesses gives none for a new source either",
  );

  const synthetic = TtscGraphMemory.from({
    project: "C:/project",
    nodes: [],
    edges: [],
  } as unknown as ITtscGraphDump);
  assert.equal(
    synthetic.source.lines("src/stable.ts"),
    undefined,
    "a no-manifest synthetic memory remains usable and source-free",
  );
  assert.equal(
    synthetic.documented,
    true,
    "only a dump of the older schema is known to lack documentation",
  );
}
