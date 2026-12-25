import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";
import {
  compilerInputHashes,
  compilerInputTextHash,
} from "ttsc/internal/compiler-input";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { graphInputReadProof } from "../../../../../packages/unplugin/src/core/transform/inputs/graphInputReadProof";

/**
 * Verifies a raw witness and compiler text share one digest only when the
 * compiler keeps the observed bytes (#3168).
 *
 * 1. Count digest calls for ordinary bytes, incomplete marks, marked UTF-8
 *    and either byte order of UTF-16 with a trailing partial unit.
 * 2. Replay a fresh and a stale witness for each codec without lending it.
 *    Require the compiler digest in both cases and preserve the source bytes.
 *
 * @evidence contracts/testing.md#behavioral-verification The dual digest operation and graph proof consume the same authored buffer.
 * @evidence contracts/testing.md#independent-expectations Literal byte sequences and their decoded UTF-8 values define both expected digests.
 * @evidence contracts/testing.md#distinguishing-cases A partial UTF-8 prefix remains raw. A complete mark alone decodes to empty text. Opposite byte orders encode the same character.
 * @evidence contracts/testing.md#execution-ownership A supplied file kind and in-memory byte reader answer the proof. The digest counter belongs to one invocation.
 */
export function test_compiler_input_hashes_share_only_unchanged_bytes(): void {
  const digest = (bytes: Buffer) =>
    createHash("sha256").update(bytes).digest("hex");
  const file = path.resolve("input.ts");
  const cases: [number[], string | undefined][] = [
    [[], undefined],
    [[65], undefined],
    [[0xff], undefined],
    [[0xef, 0xbb], undefined],
    [[0xef, 0xbb, 0xbf], ""],
    [[0xef, 0xbb, 0xbf, 65], "A"],
    [[0xff, 0xfe, 65, 0, 66], "A"],
    [[0xfe, 0xff, 0, 65, 66], "A"],
  ];
  for (const [input, decoded] of cases) {
    const bytes = Buffer.from(input);
    const original = Buffer.from(bytes);
    const raw = digest(original);
    const text = decoded === undefined ? raw : digest(Buffer.from(decoded));
    let calls = 0;
    const hashes = compilerInputHashes(bytes, (value) => {
      ++calls;
      return digest(value);
    });
    assert.deepEqual(hashes, { raw, text });
    assert.equal(calls, decoded === undefined ? 1 : 2);
    assert.equal(compilerInputTextHash(bytes), text);
    for (const codec of ["bytes", "text"] as const) {
      for (const stale of [false, true]) {
        const current = codec === "bytes" ? raw : text;
        const hash = stale ? digest(Buffer.from("other")) : current;
        const proof = graphInputReadProof(
          file,
          { ...DEFAULT_FILESYSTEM_OPERATIONS, readFile: () => bytes },
          text,
          { codec, hash, lends: false },
          "file",
        );
        assert.deepEqual(proof, { contradicted: stale, hash: text });
      }
    }
    assert.deepEqual(bytes, original);
  }
}
