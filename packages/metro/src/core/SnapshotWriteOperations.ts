import type fs from "node:fs";

/**
 * The filesystem changes a snapshot compaction makes, injectable so a test can
 * record the directory after each one. Production passes nothing and writes
 * through `node:fs`.
 *
 * A reader in another process can see the directory between any two of these
 * changes. Their order is therefore part of the snapshot protocol: take the
 * lock, claim the worker files, publish the merged main, remove the claims,
 * release the lock. The lock makes its own changes through the same members.
 *
 * @evidence contracts/common.md#principled-implementation
 *   The members are the Node functions themselves, so an injected operation
 *   accepts the arguments and reports the failures of the call it wraps.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   One optional parameter carries the write boundary, as
 *   SnapshotReadOperations does for the reader.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Production code never branches on the injection, and no fs method is
 *   patched.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   The JSDoc states why the boundary exists and the order it exposes.
 *
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   Declares a shape only; it holds no state, handle or buffer.
 *
 * @evidenceExclude contracts/performance.md#efficient-algorithms
 *   Declares a shape only; there is no loop or processing in it.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   Declares a shape only; it computes nothing to share.
 *
 * @evidenceExclude contracts/portability.md#os-neutral-implementation
 *   Declares four Node calls; the host filesystem interprets every path.
 */
export type SnapshotWriteOperations = Pick<
  typeof fs,
  "mkdirSync" | "renameSync" | "rmSync" | "writeFileSync"
>;
