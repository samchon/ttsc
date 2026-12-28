import fs from "node:fs";

import { RuntimeFilesystem } from "../../../launcher/internal/runtime/RuntimeFilesystem";

/**
 * The clock references for the files of an SDK, by device: the minted ones, and
 * for a device without one the newest change time that the SDK itself shows
 * there (samchon/ttsc#4053).
 *
 * A device writes change times by its own clock, and an ordinary process cannot
 * set them. An entry that shows the time M proves that this clock has reached
 * M. Every later write gets a stamp of at least M, so a file whose stamps are
 * older cannot change behind unchanged metadata. That is what a minted
 * reference proves as well (samchon/ttsc#3337). A file in the newest tick
 * itself is not older, so its content is still read.
 *
 * WARNING: M is taken once, before any content is read, and is held for as long
 * as the load holds its minted references. It is never raised. Otherwise a file
 * could be read, be written again in the same tick with the same size, and then
 * look older than a folder of the SDK that changed later. The digest of the
 * former bytes would pass as proven.
 *
 * M that is not earlier than the present time comes from another clock, such as
 * one that was set back, and proves nothing. The present time only refuses here
 * and never stands for a reference. A clock that was set back to a time after M
 * is not noticed, as for a minted reference.
 *
 * @param minted The references of the load. A device they cover keeps its own.
 * @param files The metadata of every selected file, taken before any is read.
 * @param directories The folders the selection was read from.
 * @param stat Observes one of these folders. It is asked only for a device that
 *   has no reference yet.
 * @param now The present time in milliseconds.
 * @returns The references by which the files are judged.
 * @evidence contracts/common.md#principled-implementation Only change times that the same device wrote supply its reference, and the strict comparison stays with `PluginContentIdentities.separable`. One value holds from the first walk of a load to its last.
 * @evidence contracts/common.md#clear-and-simple-design One function answers with the map that the existing comparison takes, so no caller has a second rule.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A modification time, which a user can set, never supplies a reference, and neither does a missing change time or the wall clock. A refused device stays refused for the load.
 * @evidence contracts/common.md#meaningful-documentation The prose states what a change time proves, why it is held, and which clocks it cannot judge.
 * @evidence contracts/portability.md#os-neutral-implementation Native device numbers and change times decide on every platform. A filesystem that reports no change time gives zero, which no stamp precedes.
 * @evidence contracts/performance.md#efficient-algorithms Covered devices cost one lookup per file and no request to the filesystem. Another device adds one pass over the metadata already taken and one stat per folder.
 * @evidence contracts/performance.md#reuse-equivalent-work Every walk of a load shares the value of the first one.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One value per device is held weakly by the references of the load and is released with them.
 */
export function observedClockReferences(
  minted: ReadonlyMap<bigint, bigint>,
  files: readonly Stamp[],
  directories: readonly string[],
  stat: (directory: string) => Stamp | undefined = statOf,
  now: () => number = Date.now,
): ReadonlyMap<bigint, bigint> {
  const own = held.get(minted) ?? new Map<bigint, bigint>();
  const newest = new Map<bigint, bigint>();
  for (const { dev } of files)
    if (!newest.has(dev) && !own.has(dev) && minted.get(dev) === undefined)
      newest.set(dev, 0n);
  if (newest.size !== 0) {
    const observe = ({ ctimeNs, dev }: Stamp): void => {
      const known = newest.get(dev);
      if (known !== undefined && ctimeNs > known) newest.set(dev, ctimeNs);
    };
    files.forEach(observe);
    for (const directory of directories) {
      const stats = stat(directory);
      if (stats !== undefined) observe(stats);
    }
    const present = BigInt(now()) * 1_000_000n;
    // Zero precedes no stamp, so it refuses the device for the whole load.
    for (const [dev, stamp] of newest)
      own.set(dev, stamp < present ? stamp : 0n);
    held.set(minted, own);
  }
  return own.size === 0 ? minted : new Map([...own, ...minted]);
}

type Stamp = Pick<fs.BigIntStats, "ctimeNs" | "dev">;

/** What each load took, by its minted references. */
const held = new WeakMap<ReadonlyMap<bigint, bigint>, Map<bigint, bigint>>();

/** A folder that vanished since the walk shows no time. */
function statOf(directory: string): Stamp | undefined {
  try {
    return fs.statSync(RuntimeFilesystem.rawRealpath(directory) ?? directory, {
      bigint: true,
    });
  } catch {
    return undefined;
  }
}
