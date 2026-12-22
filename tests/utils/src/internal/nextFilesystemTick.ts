import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { threadId } from "node:worker_threads";

/**
 * Wait until a write gets a later stamp than every write before this call.
 *
 * A record store proves bytes from metadata only when a file it writes itself
 * is strictly later than the input. Filesystems stamp with a clock of a few
 * microseconds up to some fifteen milliseconds, so the wait asks that clock
 * instead of sleeping for a fixed time.
 *
 * The probe stays in its directory and is written again by the next call. A
 * probe removed here would move the directory's own stamps in the new tick,
 * and a store proves from those that the device stamps directories.
 *
 * @param directory An existing directory on the inputs' device that outlives
 *   the case.
 * @returns A stamp in nanoseconds later than every earlier write's, and no
 *   later than any following one's.
 * @evidence contracts/common.md#principled-implementation The filesystem that stamps the inputs is asked for its clock, and both the modification and the change stamp must advance.
 * @evidence contracts/common.md#clear-and-simple-design One probe file and one bounded loop decide the tick.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No fixed sleep stands for a clock step; a clock that never advances fails the case.
 * @evidence contracts/common.md#meaningful-documentation The prose explains why stamps must differ and why the probe stays in place.
 * @evidence contracts/portability.md#os-neutral-implementation Nanosecond stamps of the actual device are compared, so no platform's resolution is assumed.
 * @evidence contracts/performance.md#efficient-algorithms The wait ends at the first later stamp, after about one millisecond an attempt.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call needs a tick later than its own start, so an earlier answer cannot serve it.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Attempts are bounded, no descriptor stays open, and a thread keeps one probe per directory.
 */
export function nextFilesystemTick(directory: string = os.tmpdir()): bigint {
  const probe = path.join(directory, `tick-${process.pid}-${threadId}.probe`);
  const write = (): fs.BigIntStats => {
    fs.writeFileSync(probe, "tick");
    return fs.statSync(probe, { bigint: true });
  };
  const cell = new Int32Array(new SharedArrayBuffer(4));
  const first = write();
  for (let attempt = 0; attempt < 5_000; ++attempt) {
    Atomics.wait(cell, 0, 0, 1);
    const next = write();
    if (next.mtimeNs > first.mtimeNs && next.ctimeNs > first.ctimeNs)
      return next.mtimeNs < next.ctimeNs ? next.mtimeNs : next.ctimeNs;
  }
  return assert.fail(`the filesystem clock of ${directory} does not advance`);
}
