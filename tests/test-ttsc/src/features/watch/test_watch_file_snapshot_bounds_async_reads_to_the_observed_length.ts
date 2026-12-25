import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { WatchFileSnapshot } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchFileSnapshot";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies bounded async watch reads against observed lengths (#3189).
 *
 * 1. Interleave two large files with different bytes and short reads.
 * 2. Compare exactly the original prefix of a growing file, all bytes
 *    before an early EOF and a size-zero file with readable contents.
 * 3. Check small, empty, nonregular and failed reads and every close.
 *
 * @evidence contracts/testing.md#behavioral-verification Authored handles expose actual read lengths, buffers and positions to the unit. The public result contains the digest and descriptor metadata.
 * @evidence contracts/testing.md#independent-expectations Each case names its expected bytes, independently hashed in one call. A later append is excluded even if the handle can return it.
 * @evidence contracts/testing.md#distinguishing-cases Whole-file reads, a shared active buffer, early termination on a short read, hashing unused bytes and retrying a failure as EOF each violate a separate assertion.
 * @evidence contracts/testing.md#execution-ownership Test-owned metadata and in-memory byte streams determine every response without a timed race or a native watcher.
 */
export async function test_watch_file_snapshot_bounds_async_reads_to_the_observed_length(): Promise<void> {
  const root = TestProject.tmpdir("ttsc-snapshot-length-");
  const file = path.join(root, "file.ts");
  fs.writeFileSync(file, "fallback");
  const chunk = 64 * 1024;
  const observe = async (
    bytes: Buffer,
    size: number,
    expected: Buffer | undefined,
    mode: "file" | "directory" | "failure" = "file",
  ) => {
    const stats = Object.assign(
      fs.statSync(mode === "directory" ? root : file, { bigint: true }),
      { size: BigInt(size) },
    );
    const buffers = new Set<Buffer>();
    let cursor = 0;
    let closes = 0;
    let whole = 0;
    let reads = 0;
    let largestEnd = 0;
    const handle = {
      stat: async () => stats,
      readFile: async () => {
        ++whole;
        return bytes;
      },
      read: async (
        buffer: Buffer,
        offset: number,
        length: number,
        position: number | null,
      ) => {
        ++reads;
        buffers.add(buffer);
        const start = position ?? cursor;
        largestEnd = Math.max(largestEnd, start + length);
        if (mode === "failure" && reads === 2) throw new Error("read failed");
        const end = Math.min(start + length, start + 17003, bytes.length);
        const bytesRead = bytes.copy(buffer, offset, start, end);
        cursor = start + bytesRead;
        return { bytesRead };
      },
      close: async () => {
        ++closes;
      },
    };
    const result = await WatchFileSnapshot.readAsync(file, async () => handle);
    assert.equal(whole, 0, "a snapshot must not request all bytes at once");
    assert.equal(closes, 1);
    assert.equal(buffers.size, mode === "directory" ? 0 : 1);
    for (const buffer of buffers) assert.ok(buffer.length <= chunk);
    if (size > 0) assert.ok(largestEnd <= size);
    if (mode === "failure") {
      assert.equal(reads, 2);
      assert.equal(result.stats?.size, 8n);
    } else assert.equal(result.stats, stats);
    assert.equal(
      result.fingerprint,
      expected === undefined ? "" : crypto.hash("sha256", expected, "hex"),
    );
    if (expected !== undefined) assert.equal(cursor, expected.length);
    return buffers;
  };
  const first = Buffer.alloc(3 * chunk + 1, 21);
  const second = Buffer.alloc(2 * chunk + 19, 42);
  const [a, b] = await Promise.all([
    observe(Buffer.concat([first, second]), first.length, first),
    observe(second, second.length + chunk, second),
  ]);
  for (const buffer of a) assert.ok(!b.has(buffer));
  await observe(first, 0, first);
  await observe(Buffer.alloc(0), 0, Buffer.alloc(0));
  await observe(second, 1, second.subarray(0, 1));
  await observe(second, second.length, undefined, "directory");
  await observe(second, second.length, undefined, "failure");
}
