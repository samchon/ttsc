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
