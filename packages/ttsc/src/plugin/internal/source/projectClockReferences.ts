import { PluginContentIdentities } from "./PluginContentIdentities";

/**
 * Mint the clock references a resident consumer judges a project's file
 * metadata against, by device: one on each device that holds a temporary
 * directory the environment names and, when the project lies on another device,
 * one in the private directory of its installation (samchon/ttsc#1972).
 *
 * A stamp strictly older than its device's reference cannot be shared by a
 * later write, so unchanged metadata stands for unchanged content. A device
 * absent from the result proves nothing. A consumer mints again for each proof,
 * because a clock rolled back since the last one would make a newer write look
 * older.
 *
 * @evidence contracts/common.md#principled-implementation Each reference is the stamp a fresh probe got on its own device, the separation rule the content identity store applies.
 * @evidence contracts/common.md#clear-and-simple-design The store owns minting and directory selection; this entry exposes them to consumers outside the package.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A device whose probe cannot be written gets no reference, so its files are read by content.
 * @evidence contracts/common.md#meaningful-documentation The comment states where references are minted, what they prove and why they are renewed.
 * @evidence contracts/portability.md#os-neutral-implementation Devices reported by native metadata select the directories; no volume or OS name is inspected.
 * @evidence contracts/performance.md#efficient-algorithms One probe write for each device of the few temporary directories and the project, independent of the project's size.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A reference must be newer than the previous proof, so nothing is reused between calls.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Probes are removed by the store; the returned map is the caller's.
 */
export function projectClockReferences(
  /** Project whose device and installation select the probe directories. */
  projectRoot: string,
): ReadonlyMap<bigint, bigint> {
  return PluginContentIdentities.temporaryReference(projectRoot, new Map())
    .references;
}
