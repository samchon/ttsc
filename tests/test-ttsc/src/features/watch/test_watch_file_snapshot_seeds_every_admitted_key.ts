import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { WatchFileSnapshot } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchFileSnapshot";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies large watch admissions preserve each file's identity and bytes.
 *
 * 1. Give distinct keys alternating sources, an empty file and a missing file.
 * 2. Check every returned stamp and change time, including a partial batch.
 * 3. Admit a single new key without collecting times.
 * 4. Distinguish a failed read from the digest of an empty file.
 *
 * @evidence contracts/testing.md#behavioral-verification The production reader seeds a large population from real files. Repeated paths keep the fixture small.
 * @evidence contracts/testing.md#independent-expectations Native stats and a whole-buffer SHA-256 give the expected values independently of batching and streaming.
 * @evidence contracts/testing.md#distinguishing-cases Missing, empty, short and multi-buffer inputs span complete and partial batches. A retained key stays intact. The result must hold even on hosts with one reader.
 * @evidence contracts/testing.md#execution-ownership The watch unit runner calls the snapshot owner directly using temporary files. It starts no compiler or watch host.
 */
export function test_watch_file_snapshot_seeds_every_admitted_key(): void {
  const root = TestProject.tmpdir("ttsc-watch-stamps-");
  const cases = [undefined, "", "short", "x".repeat(65537), "last"].map(
    (bytes, index) => {
      const file = path.join(root, String(index));
      if (bytes === undefined)
        return {
          file,
          stamp: { content: "", fingerprint: "", owner: "" },
          time: undefined,
        };
      fs.writeFileSync(file, bytes);
      const stat = fs.statSync(file, { bigint: true });
      return {
        file,
        stamp: {
          content: `${stat.mtimeNs}:${stat.ctimeNs}:${stat.size}`,
          owner: `${stat.dev}:${stat.ino}`,
          fingerprint: crypto.createHash("sha256").update(bytes).digest("hex"),
        },
        time:
          Number(
            (stat.mtimeNs > stat.ctimeNs ? stat.mtimeNs : stat.ctimeNs) / 1000n,
          ) / 1000,
      };
    },
  );
  const empty = cases[1]!;
  const stats = fs.statSync(empty.file, { bigint: true });
  assert.equal(WatchFileSnapshot.holds(empty.stamp, stats), stats.ctimeNs > 0n);
  assert.equal(
    WatchFileSnapshot.holds(WatchFileSnapshot.stamp(stats, ""), stats),
    false,
  );
  const entries = Array.from({ length: 4101 }, (_, index): [string, string] => [
    String(index),
    cases[index % cases.length]!.file,
  ]);
  const snapshots = new Map<string, WatchFileSnapshot.Stamp>();
  const times = new Map<string, number | undefined>();
  WatchFileSnapshot.seed(entries, snapshots, times);
  assert.equal(snapshots.size, entries.length);
  assert.equal(times.size, entries.length);
  for (const [index, [key]] of entries.entries()) {
    const expected = cases[index % cases.length]!;
    assert.deepEqual(snapshots.get(key), expected.stamp);
    assert.equal(times.get(key), expected.time);
  }
  WatchFileSnapshot.seed([["new", cases[2]!.file]], snapshots);
  assert.deepEqual(snapshots.get("new"), cases[2]!.stamp);
  assert.deepEqual(snapshots.get("3"), cases[3]!.stamp);
}
