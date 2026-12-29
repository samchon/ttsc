/**
 * Compaction locking, worker-file claiming, and crash-leftover sweeping for
 * `@ttsc/metro` snapshot storage.
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DirectoryLock } from "ttsc/internal/lock";

import type { SnapshotWriteOperations } from "./SnapshotWriteOperations";
import { hasErrorCode } from "./hasErrorCode";
import {
  CLAIMED_WORKER_SNAPSHOT_PREFIX,
  KEY_BASELINE_PREFIX,
  type SnapshotDocument,
  UNHEALTHY_SNAPSHOT_PREFIX,
  WORKER_SNAPSHOT_PREFIX,
  writeSnapshotDocument,
} from "./snapshotCodec";

/** Directory lock serializing the one mutable main-snapshot rewrite. */
const SNAPSHOT_COMPACTION_LOCK = "snapshot-compaction.lock.v3";

/**
 * The lock of earlier versions, and the prefix it had before it was published
 * and after it was retired. Nothing takes it any more.
 */
const FORMER_COMPACTION_LOCK = "snapshot-compaction.lock";
const FORMER_COMPACTION_PREFIX = ".snapshot-compaction-";

/**
 * The age at which a lock or a temp file belongs to nobody. A compaction takes
 * seconds, and one that wakes up later finds its lock lost.
 */
const SNAPSHOT_LEFTOVER_AGE_MS = 24 * 60 * 60 * 1000;

/** The age no ordinary Metro session, and so no run baseline in use, reaches. */
const KEY_BASELINE_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The compaction lock while its holder rewrites the main snapshot.
 *
 * @evidence contracts/common.md#principled-implementation Exposes explicit ownership assertion, fenced publication, and release operations for the active lock generation.
 * @evidence contracts/common.md#clear-and-simple-design Three-operation handle isolating `DirectoryLock` lease mechanics from compaction logic.
 * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Pure interface without executable logic.
 * @evidence contracts/common.md#meaningful-documentation Member comments explain loss detection before publication, removal, and release.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure interface delegating OS lock rules to `DirectoryLock`.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Pure interface with no runtime computation.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure interface with no caching behavior.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Pure interface; callers must invoke `release()`.
 */
export interface SnapshotCompactionLock {
  /**
   * Throw once another process took the lock. A holder that slept calls it
   * directly before each file it removes. A takeover between the call and that
   * one removal does no harm: the names of merged files are unique, and what
   * they recorded is in the successor's document or in what this holder keeps.
   *
   * @evidence contracts/common.md#principled-implementation Verifies current lease ownership before every compaction side effect.
   * @evidence contracts/common.md#clear-and-simple-design Single zero-argument fence method.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Throws immediately upon ownership loss rather than proceeding on stale state.
   * @evidence contracts/common.md#meaningful-documentation States exact timing and safety of ownership verification.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Interface signature delegating lock semantics to `DirectoryLock`.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Interface signature with no runtime computation.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Interface signature with no caching behavior.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Interface signature retaining no state.
   */
  assert: () => void;

  /**
   * Replace `file` with `document`, or throw when the lock is no longer this
   * holder's. The document is written inside the held generation and renamed
   * from there. Losing the lock moves the generation away, so a holder that
   * slept until then has nothing left to rename.
   *
   * @evidence contracts/common.md#principled-implementation Publishes atomically from the held lock generation after verifying lease ownership.
   * @evidence contracts/common.md#clear-and-simple-design Single fenced publication method isolating lock-directory staging.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Never overwrites the main snapshot after losing lock ownership.
   * @evidence contracts/common.md#meaningful-documentation Explains generation-scoped staging and lost-lock behavior.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Interface signature delegating file operations to `writeSnapshotDocument`.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Interface signature with no runtime computation.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Interface signature with no caching behavior.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Interface signature retaining no state.
   */
  publish: (file: string, document: SnapshotDocument) => void;

  /**
   * Release the lock, or throw when it is no longer this holder's.
   *
   * @evidence contracts/common.md#principled-implementation Releases the owned lock generation and surfaces takeover errors so callers degrade to non-reusable tokens.
   * @evidence contracts/common.md#clear-and-simple-design Single teardown method called in the compactor's `finally` block.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Never silently ignores lost ownership during release.
   * @evidence contracts/common.md#meaningful-documentation States release and takeover error behavior.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Interface signature delegating lock release to `DirectoryLock`.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Interface signature with no runtime computation.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Interface signature with no caching behavior.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Interface signature whose implementation releases the lock directory.
   */
  release: () => void;
}

/**
 * Take the process-shared lock for the mutable main snapshot.
 *
 * No process waits while holding a reusable run identity, so a process that
 * meets a holder degrades immediately to a nonce. A holder whose process ended
 * loses the lock to this call, also when another process has its id now or a
 * power loss emptied its record (samchon/ttsc#2645). One that cannot be asked,
 * because two containers can share the volume (samchon/ttsc#2521), loses it
 * once its last sign is a day old, long after any compaction, and the next run
 * then gets it. A holder that still wakes up after that finds its lock lost
 * before it replaces the main snapshot or removes a file, keeps what it merged
 * in a recovery document and reports its run as non-reusable.
 *
 * Until then every run that meets the lock takes a nonce key, and readers treat
 * it as unsettled state. A refusal by the system that reads like that of a held
 * lock costs the run its reuse too.
 *
 * @evidence contracts/common.md#principled-implementation Uses `DirectoryLock` with non-waiting contention reporting, dead/forgotten holder collection, and fenced atomic publication from inside the held generation directory.
 * @evidence contracts/common.md#clear-and-simple-design Isolates compaction lock acquisition and fencing into one helper returning `undefined` on contention.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Never fabricates lock ownership or overwrites the main snapshot after lease loss.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain contention degradation, dead-holder takeover, and fencing.
 * @evidence contracts/portability.md#os-neutral-implementation Delegates OS directory-lock semantics to `DirectoryLock` and forwards the caller's `SnapshotWriteOperations`.
 * @evidence contracts/performance.md#efficient-algorithms Non-waiting acquisition costs one lock attempt plus leftover lock collection without blocking or sleeping.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Acquires a fresh lock generation per compaction.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Transfers lock lease ownership to the caller, which releases it in a `finally` block.
 */
export function acquireSnapshotCompactionLock(
  directory: string,
  operations: SnapshotWriteOperations,
): SnapshotCompactionLock | undefined {
  const lock = new DirectoryLock(
    path.join(directory, SNAPSHOT_COMPACTION_LOCK),
    {
      label: "Metro snapshot compaction lock",
      contention: "report",
      forgottenMs: SNAPSHOT_LEFTOVER_AGE_MS,
      system: { files: { ...fs, ...operations } },
      // The name tells the kind already. A marker file could go alone when a
      // removal of the cache stops halfway, and nobody could use the rest.
      unmarked: true,
    },
  );
  const lease = lock.take();
  // It frees the lock of a forgotten holder for the next run, and removes what
  // killed processes left inside.
  lock.collect();
  if (lease === undefined) return undefined;
  const assert = (): void => {
    if (!lease.owns())
      throw new Error("Metro snapshot compaction lock ownership changed.");
  };
  return {
    assert,
    publish: (file, document) =>
      writeSnapshotDocument(file, document, operations, {
        temp: path.join(lease.directory, `main-${lease.generation}.json`),
        // A lock lost before the write leaves the document in the directory of
        // the successor, where only this check stops the rename.
        permit: assert,
      }),
    release: () => {
      if (!lock.release(lease))
        throw new Error("Metro snapshot compaction lock ownership changed.");
    },
  };
}

/**
 * The path that exists exactly while a compaction holds the lock.
 *
 * @evidence contracts/common.md#principled-implementation Matches `DirectoryLock.CURRENT` inside the compaction lock directory so readers fence against active rewrites.
 * @evidence contracts/common.md#clear-and-simple-design Single path helper shared between lock acquisition and concurrent readers.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Uses `DirectoryLock.CURRENT` directly rather than hardcoding internal lock filenames.
 * @evidence contracts/common.md#meaningful-documentation States exact lock-presence invariant.
 * @evidence contracts/portability.md#os-neutral-implementation Uses `path.join` for native separators.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Constant path join.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure path join.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Returns a string and retains nothing.
 */
export function heldCompactionLock(directory: string): string {
  return path.join(directory, SNAPSHOT_COMPACTION_LOCK, DirectoryLock.CURRENT);
}

/**
 * Move each live worker document to a unique immutable name before reading it.
 *
 * A concurrent worker publishes its next cumulative document at the original
 * name, so deleting the claimed copy after the main write can never erase a
 * newer observation. Claimed names still match the reader prefix, keeping the
 * worker-before-main visibility invariant during compaction.
 *
 * The caller holds the lock inside `directory`. A directory that is gone took
 * the lock along, and the failure ends the compaction.
 *
 * @evidence contracts/common.md#principled-implementation Atomically renames each unclaimed worker snapshot to a unique claimed filename, ignoring `ENOENT` races while propagating all other errors.
 * @evidence contracts/common.md#clear-and-simple-design Single directory pass separating claiming from reading and deletion.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Never deletes live worker names directly or suppresses non-`ENOENT` rename failures.
 * @evidence contracts/common.md#meaningful-documentation Explains why renaming preserves concurrent worker writes and reader visibility.
 * @evidence contracts/portability.md#os-neutral-implementation Uses native `path.join` and the caller's `SnapshotWriteOperations.renameSync`.
 * @evidence contracts/performance.md#efficient-algorithms Single linear scan over `directory` entries with one rename per unclaimed worker file.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Claims newly observed worker snapshots once per compaction.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains no handles or in-memory state.
 */
export function claimWorkerFiles(
  directory: string,
  operations: SnapshotWriteOperations,
): void {
  const claim = `${process.pid.toString(36)}-${randomBytes(6).toString("hex")}`;
  for (const name of fs.readdirSync(directory)) {
    if (
      !name.startsWith(WORKER_SNAPSHOT_PREFIX) ||
      name.startsWith(CLAIMED_WORKER_SNAPSHOT_PREFIX) ||
      !name.endsWith(".json")
    ) {
      continue;
    }
    try {
      operations.renameSync(
        path.join(directory, name),
        path.join(
          directory,
          `${CLAIMED_WORKER_SNAPSHOT_PREFIX}${claim}-${name.slice(WORKER_SNAPSHOT_PREFIX.length)}`,
        ),
      );
    } catch (error) {
      if (!hasErrorCode(error, "ENOENT")) {
        throw error;
      }
    }
  }
}

/**
 * Yield crash-leftover files old enough to sweep at compaction.
 *
 * Covers temp files of the atomic writer, recovery temp files in the parent
 * directory, locks of earlier versions in every state, and expired run
 * baselines. Only entries older than their age threshold qualify so live
 * concurrent Metro instances never lose in-flight files.
 *
 * @evidence contracts/common.md#principled-implementation Filters by exact leftover naming patterns and checks `lstatSync(file).mtimeMs` against the age horizon immediately before yielding.
 * @evidence contracts/common.md#clear-and-simple-design Lazy generator yields candidate paths to the compactor's fenced removal loop without buffering full lists.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Never removes young temp files or active baselines that could belong to a concurrent process.
 * @evidence contracts/common.md#meaningful-documentation States all swept categories and the safety rationale for age thresholds.
 * @evidence contracts/portability.md#os-neutral-implementation Uses `lstatSync` (not following links) and `path.join`/`path.dirname` across all OSes.
 * @evidence contracts/performance.md#efficient-algorithms Linear scan over snapshot and cache directory names with one `lstatSync` per matching leftover name.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Observes current directory entries at compaction end.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Streams paths lazily and retains no handles.
 */
export function* iterateAbandonedFiles(directory: string): Iterable<string> {
  yield* iterateOlderEntries(
    directory,
    SNAPSHOT_LEFTOVER_AGE_MS,
    (name) =>
      name.endsWith(".tmp") ||
      name === FORMER_COMPACTION_LOCK ||
      name.startsWith(FORMER_COMPACTION_PREFIX),
  );
  yield* iterateOlderEntries(
    path.dirname(directory),
    SNAPSHOT_LEFTOVER_AGE_MS,
    (name) =>
      name.startsWith(UNHEALTHY_SNAPSHOT_PREFIX) && name.endsWith(".tmp"),
  );
  yield* iterateOlderEntries(
    directory,
    KEY_BASELINE_AGE_MS,
    (name) => name.startsWith(KEY_BASELINE_PREFIX) && name.endsWith(".json"),
  );
}

/**
 * The selected entries last written longer ago than `age`, each looked at right
 * before its removal. The compaction has read both directories by now. A
 * listing that fails here means that they changed under its lock, and ends it.
 */
function* iterateOlderEntries(
  directory: string,
  age: number,
  selects: (name: string) => boolean,
): Iterable<string> {
  const horizon = Date.now() - age;
  for (const name of fs.readdirSync(directory)) {
    if (!selects(name)) continue;
    const file = path.join(directory, name);
    let written: number;
    try {
      written = fs.lstatSync(file).mtimeMs;
    } catch {
      // Its writer renamed or removed it, or Windows is still deleting it.
      continue;
    }
    if (written < horizon) yield file;
  }
}
