import fs from "node:fs";

/**
 * State a directory's membership stamp on a device whose probe moved both
 * directory timestamps. A linked root needs a separable stamp for the link and
 * the directory it names. An unavailable stamp requires enumeration.
 *
 * @evidence contracts/common.md#principled-implementation Identity, mode, link count and both timestamps witness the directory; both timestamps must precede the device's reference. A linked root records both ends, so retargeting and membership changes have independent witnesses.
 * @evidence contracts/common.md#clear-and-simple-design One observer serves the plugin loader and adapter with their own metadata operations and clock references.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Unsupported devices, non-directories, unseparable stamps and failed observations yield no witness.
 * @evidence contracts/common.md#meaningful-documentation The prose states the device qualification, link rule and fallback.
 * @evidence contracts/portability.md#os-neutral-implementation The caller's native bigint metadata identifies devices and links without assuming a volume's capabilities.
 * @evidence contracts/performance.md#efficient-algorithms One lstat and a following stat only for a link, with at most two fixed-field signatures.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work This observes current metadata; the listing owner compares it with the earlier stamp.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Only the signature escapes.
 */
export function pluginSourceDirectoryEvidence(
  directory: string,
  references: ReadonlyMap<bigint, bigint>,
  listings: ReadonlySet<bigint>,
  filesystem: {
    lstat(file: string): fs.BigIntStats;
    statBigInt(file: string): fs.BigIntStats;
  } = NATIVE,
): string | undefined {
  if (listings.size === 0) return undefined;
  const stated = (stats: fs.BigIntStats): string | undefined => {
    const reference = references.get(stats.dev);
    return listings.has(stats.dev) &&
      reference !== undefined &&
      stats.mtimeNs < reference &&
      stats.ctimeNs < reference
      ? [
          stats.dev,
          stats.ino,
          stats.mode,
          stats.nlink,
          stats.mtimeNs,
          stats.ctimeNs,
        ].join(":")
      : undefined;
  };
  try {
    const entry = filesystem.lstat(directory);
    const own = stated(entry);
    if (own === undefined) return undefined;
    if (!entry.isSymbolicLink()) return entry.isDirectory() ? own : undefined;
    const target = filesystem.statBigInt(directory);
    if (!target.isDirectory()) return undefined;
    const named = stated(target);
    return named === undefined ? undefined : `${own}>${named}`;
  } catch {
    return undefined;
  }
}

const NATIVE = {
  lstat: (file: string) => fs.lstatSync(file, { bigint: true }),
  statBigInt: (file: string) => fs.statSync(file, { bigint: true }),
};
