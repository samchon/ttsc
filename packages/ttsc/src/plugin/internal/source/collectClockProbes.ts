import fs from "node:fs";
import path from "node:path";

/**
 * Remove the clock probes that killed processes left in `directory`.
 *
 * A probe lives for the few calls that read its stamp, and its writer removes
 * it at once. A process killed in between leaves it. Nothing prunes the small
 * directories outside a cache root that hold probes, so the first mint of a
 * process collects them. The Go hosts name their probes alike.
 *
 * @param directory A probe directory of this user.
 * @param now The wall clock in milliseconds.
 * @evidence contracts/common.md#principled-implementation Ten minutes exceed the life of a probe many times over, and a process stopped for longer loses only its reference: its next proof reads the content.
 * @evidence contracts/common.md#clear-and-simple-design One listing and one rule; minting stays with its owner.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Only the probe name selects a file, so nothing else in the directory is touched.
 * @evidence contracts/common.md#meaningful-documentation The prose states how a probe is left and who collects it.
 * @evidence contracts/portability.md#os-neutral-implementation Native listing, metadata and removal; a refused removal is left to a later process.
 * @evidence contracts/performance.md#efficient-algorithms One listing, and one metadata request for each leftover.
 * @evidence contracts/performance.md#reuse-equivalent-work A directory is collected once in a process's lifetime.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Leftovers last until a later run instead of for good; the process keeps the path of each collected directory, of which there is one for each device of the temporary directories and the project.
 */
export function collectClockProbes(
  directory: string,
  now: number = Date.now(),
): void {
  if (collected.has(directory)) return;
  if (collected.size >= MAX_COLLECTED) {
    const oldest = collected.values().next().value;
    if (oldest !== undefined) collected.delete(oldest);
  }
  collected.add(directory);
  let names: string[];
  try {
    names = fs.readdirSync(directory);
  } catch {
    return;
  }
  for (const name of names) {
    if (!PROBE.test(name)) continue;
    const probe = path.join(directory, name);
    try {
      if (now - fs.lstatSync(probe).mtimeMs >= SETTLED_AGE_MS)
        fs.unlinkSync(probe);
    } catch {
      // Gone already, or left for a later process.
    }
  }
}

/** The name `PluginContentIdentities` and `ttscgraph` give a probe. */
const PROBE = /^clock-[0-9a-f-]+\.probe$/;

/** A probe this old belongs to no running mint. */
const SETTLED_AGE_MS = 10 * 60 * 1000;

/** The directories this process has collected. */
const collected = new Set<string>();
const MAX_COLLECTED = 64;
