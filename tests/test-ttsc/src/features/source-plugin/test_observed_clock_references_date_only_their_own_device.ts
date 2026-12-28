import assert from "node:assert/strict";
import type fs from "node:fs";

import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { observedClockReferences } from "../../../../../packages/ttsc/src/plugin/internal/source/observedClockReferences";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies which change times of an SDK can stand for the clock of its device
 * (samchon/ttsc#4053).
 *
 * A wrong reference lets a rewritten file pass as unchanged
 * (samchon/ttsc#3337), and a needless question costs every usual setup a
 * request for each folder of the SDK.
 *
 * 1. Judge files on a device without a probe by the entries around them: one
 *    time for all, a folder that changed later, no change time at all, and a
 *    newest time that is not earlier than the present.
 * 2. Put the newer folder on another device: it dates no file here.
 * 3. Supply a probe for the device: it decides alone, and no folder is asked.
 * 4. Judge again in the same load after a folder changed: the first answer
 *    stays, and no folder is asked. Another load takes the newer time.
 *
 * @evidence contracts/testing.md#behavioral-verification The production rule answers, and the production comparison judges each file by its answer.
 * @evidence contracts/testing.md#independent-expectations Each row names by hand the files that are older than a clock its device is known to have reached.
 * @evidence contracts/testing.md#distinguishing-cases Equal, later, missing and future times, one and two devices, with and without a probe, and a first and a second question of one load.
 * @evidence contracts/testing.md#execution-ownership Authored stamps and an authored present time. Nothing is read, written or started.
 */
export function test_observed_clock_references_date_only_their_own_device(): void {
  const rows: {
    name: string;
    /** The probes, by device. */
    minted?: [bigint, bigint][];
    files: Stamp[];
    folders: Stamp[];
    settled: boolean[];
    asked?: number;
  }[] = [
    {
      name: "one time for every entry",
      files: [at(1n, 5n), at(1n, 5n)],
      folders: [at(1n, 5n)],
      settled: [false, false],
    },
    {
      name: "a folder that changed later",
      files: [at(1n, 5n), at(1n, 6n)],
      folders: [at(1n, 7n)],
      settled: [true, true],
    },
    {
      name: "a file that changed last",
      files: [at(1n, 5n), at(1n, 9n)],
      folders: [at(1n, 7n)],
      settled: [true, false],
    },
    {
      name: "no change time",
      files: [at(1n, 0n), at(1n, 0n)],
      folders: [at(1n, 0n)],
      settled: [false, false],
    },
    {
      name: "a newest time equal to the present",
      files: [at(1n, 5n)],
      folders: [at(1n, PRESENT)],
      settled: [false],
    },
    {
      name: "a newest time after the present",
      files: [at(1n, 5n)],
      folders: [at(1n, 7n), at(1n, PRESENT + 1n)],
      settled: [false],
    },
    {
      name: "a newer folder on another device",
      files: [at(1n, 5n)],
      folders: [at(2n, 9n)],
      settled: [false],
    },
    {
      name: "a probe on the device",
      minted: [[1n, 6n]],
      files: [at(1n, 5n), at(1n, 7n)],
      folders: [at(1n, 9n)],
      settled: [true, false],
      asked: 0,
    },
    {
      name: "a probe on one of two devices",
      minted: [[1n, 6n]],
      files: [at(1n, 7n), at(2n, 7n)],
      folders: [at(1n, 9n), at(2n, 9n)],
      settled: [false, true],
    },
  ];
  const ledger = new TestFailureLedger();
  for (const { asked, files, folders, minted, name, settled } of rows)
    ledger.row(name, () => {
      const answer = judge(new Map(minted), files, folders);
      assert.deepEqual(answer, { asked: asked ?? folders.length, settled });
    });
  ledger.row("a folder that changed within one load", () => {
    const load = new Map<bigint, bigint>();
    const files = [at(1n, 5n)];
    const newer = [at(1n, 9n)];
    assert.deepEqual(judge(load, files, [at(1n, 5n)]), {
      asked: 1,
      settled: [false],
    });
    assert.deepEqual(judge(load, files, newer), { asked: 0, settled: [false] });
    assert.deepEqual(judge(new Map(), files, newer), {
      asked: 1,
      settled: [true],
    });
  });
  ledger.throwIfFailed("a file was dated by a clock that cannot date it");
}

type Stamp = Pick<fs.BigIntStats, "ctimeNs" | "dev">;

/** The present time of every row, in nanoseconds. */
const PRESENT = 1_000_000n;

function at(dev: bigint, ctimeNs: bigint): Stamp {
  return { ctimeNs, dev };
}

/** Which files count as settled, and how many folders were asked for it. */
function judge(
  minted: ReadonlyMap<bigint, bigint>,
  files: readonly Stamp[],
  folders: readonly Stamp[],
): { asked: number; settled: boolean[] } {
  let asked = 0;
  const references = observedClockReferences(
    minted,
    files,
    folders.map((_, index) => String(index)),
    (folder) => {
      ++asked;
      return folders[Number(folder)];
    },
    () => Number(PRESENT / 1_000_000n),
  );
  return {
    asked,
    settled: files.map((stamp) =>
      PluginContentIdentities.separable(references, {
        ...stamp,
        // It has to be older than the reference too. Here it always is, so the
        // change time decides each row.
        mtimeNs: 0n,
      } as fs.BigIntStats),
    ),
  };
}
