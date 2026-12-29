/**
 * Persisted delivered-project snapshot storage, compaction, and worker
 * recording for `@ttsc/metro`.
 */
import { BoundedMap } from "@ttsc/unplugin/api";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { filesystemPathIdentityKey } from "ttsc/path-identity";

import type { SnapshotReadOperations } from "./SnapshotReadOperations";
import type { SnapshotWriteOperations } from "./SnapshotWriteOperations";
import type { TtscMetroProjectView } from "./TtscMetroProjectView";
import {
  HOST_SNAPSHOT_READ_OPERATIONS,
  MAIN_SNAPSHOT,
  SNAPSHOT_LISTING_ATTEMPTS,
  SNAPSHOT_VERSION,
  type SnapshotDocument,
  UNHEALTHY_SNAPSHOT_PREFIX,
  WORKER_SNAPSHOT_PREFIX,
  hasReadableMainSnapshot,
  isClaimedWorkerSnapshot,
  isReusableSnapshotRunId,
  readKeyBaseline,
  readMainDocument,
  readUnhealthySnapshots,
  readWorkerFiles,
  snapshotCacheDirectory,
  snapshotDirectory,
  uncompactedWorkerEntries,
  writeKeyBaseline,
  writeSnapshotDocument,
} from "./snapshotCodec";
import {
  type SnapshotCompactionLock,
  acquireSnapshotCompactionLock,
  claimWorkerFiles,
  heldCompactionLock,
  iterateAbandonedFiles,
} from "./snapshotLock";

export { writeKeyBaseline };

/** The wait between two passes, in which a compaction elsewhere can finish. */
const SNAPSHOT_PAUSE_MS = 5;

/**
 * How many recorded projects without a config the main snapshot keeps. Below
 * it, a project that returns with its branch finds its results again.
 */
const ABSENT_PROJECT_LIMIT = 32;

/** Run-token prefix that forces every transformer key to be non-reusable. */
const NON_REUSABLE_RUN_PREFIX = "nonce:";

/** Maximum unhealthy snapshot bases remembered in one process. */
const MAX_UNHEALTHY_SNAPSHOTS = 64;

/**
 * Union of the snapshot state readable on disk.
 *
 * @evidence contracts/common.md#principled-implementation Carries only the validated epoch identifier and sorted absolute paths of unwalked delivered projects read from trusted snapshot documents.
 * @evidence contracts/common.md#clear-and-simple-design Minimal two-field data contract shared between snapshot storage and fingerprint calculation.
 * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Pure data interface without executable logic.
 * @evidence contracts/common.md#meaningful-documentation Each field documents its exact role in epoch invalidation and project walks.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure interface carrying native absolute paths as opaque strings.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Pure interface with no runtime computation.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure interface with no caching behavior.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Pure interface; callers own returned snapshot values.
 */
export interface SnapshotState {
  /** Random epoch id minted when the main snapshot was created. */
  id: string;

  /**
   * Selected tsconfigs of delivered projects that their run's static key did
   * not walk. The next key walks each under its own policy, so a file that
   * joins such a program by root selection alone, such as a global declaration,
   * moves the key (samchon/ttsc#2144).
   */
  projects: string[];
}

/**
 * Explicit owner of per-process Metro snapshot health state.
 *
 * Keeps the bounded set of bases whose latest snapshot or recovery write failed
 * scoped to one owner rather than an unreleased process global, with an
 * explicit `clear()` release boundary.
 *
 * @evidence contracts/common.md#principled-implementation Scopes in-memory unhealthy snapshot tracking to one explicit store instance so independent callers or injected write views cannot cross-contaminate one another.
 * @evidence contracts/common.md#clear-and-simple-design Binds `prepareSnapshot`, `readSnapshotState`, `createSnapshotRecorder`, and `clear` to one bounded Set without duplicating snapshot protocol logic.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Uses `BoundedMap.add` for exact LRU capping and never fabricates healthy reads while a base is marked unhealthy.
 * @evidence contracts/common.md#meaningful-documentation Native prose states explicit health-state ownership and release semantics.
 * @evidence contracts/portability.md#os-neutral-implementation Delegates native path normalization to `snapshotPathKey` and forwards all filesystem operations through the caller's read/write boundaries.
 * @evidence contracts/performance.md#efficient-algorithms O(1) Set membership checks and bounded LRU updates per base.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Tracks unhealthy invalidation state only; disk reads remain owned by snapshot operations.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Caps retained unhealthy base keys at `MAX_UNHEALTHY_SNAPSHOTS` (64) and releases all entries on `clear()`.
 */
export function createSnapshotStore(): {
  clear: () => void;
  createSnapshotRecorder: (
    runId?: string,
    operations?: SnapshotWriteOperations,
  ) => {
    record: (props: { project: TtscMetroProjectView }) => void;
  };
  prepareSnapshot: (
    projectRoot: string | undefined,
    operations?: SnapshotWriteOperations,
  ) => string;
  readSnapshotState: (
    base: string,
    operations?: SnapshotReadOperations,
  ) => SnapshotState | undefined;
} {
  const unhealthySnapshots = new Set<string>();
  return {
    clear: () => unhealthySnapshots.clear(),
    createSnapshotRecorder: (runId, operations = fs) =>
      createSnapshotRecorderWithHealth(unhealthySnapshots, runId, operations),
    prepareSnapshot: (projectRoot, operations = fs) =>
      prepareSnapshotWithHealth(unhealthySnapshots, projectRoot, operations),
    readSnapshotState: (base, operations = HOST_SNAPSHOT_READ_OPERATIONS) =>
      readSnapshotStateWithHealth(unhealthySnapshots, base, operations),
  };
}

/** Default host snapshot store backing the top-level convenience functions. */
const hostSnapshotStore = createSnapshotStore();

function markUnhealthySnapshot(
  unhealthySnapshots: Set<string>,
  baseKey: string,
): void {
  BoundedMap.add(unhealthySnapshots, baseKey, MAX_UNHEALTHY_SNAPSHOTS);
}

/**
 * Resolve the base directory both fingerprint sides agree on: Metro's
 * `projectRoot` when known (`withTtsc` reads it from the config, `getCacheKey`
 * from Metro's cache-key options, the transformer from each file's transform
 * options — all the same value in a real Metro run), else the working directory
 * Metro was launched from.
 *
 * @evidence contracts/common.md#principled-implementation
 *   Node path.resolve provides one agreed base for config preparation, static
 *   keying and worker recording. A nonempty projectRoot wins; absent or empty
 *   input uses cwd.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   One helper defines the shared base fallback for preparation, keying and
 *   worker recording instead of giving each boundary its own anchor policy.
 *
 * @evidenceExclude contracts/performance.md#efficient-algorithms
 *   This operation delegates one path resolution and chooses a fallback; it
 *   owns no collection-processing strategy.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   The base depends on caller input and current cwd; this pure mapping
 *   coordinates no shared computation.
 *
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   It returns a directory string and owns no retained state or handle.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   It computes a directory value without changing the filesystem, foreign
 *   APIs or consumer-specific behavior.
 *
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Node path.resolve and process.cwd handle native path roots and separators
 *   on supported OSes. No URL conversion or process spawning occurs.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   The native JSDoc explains shared base ownership and the absent/empty
 *   projectRoot fallback. Checked against the documentation skill: separate
 *   paragraphs state the contract and why its nonobvious boundary matters;
 *   field comments retain their own useful facts.
 */
export function resolveFingerprintBase(
  projectRoot: string | undefined,
): string {
  return path.resolve(
    typeof projectRoot === "string" && projectRoot.length !== 0
      ? projectRoot
      : process.cwd(),
  );
}

/**
 * Lexical spelling used by main and worker processes. Native name case stays
 * exact because an OS name cannot establish directory case sensitivity. A
 * differently spelled alias is recorded beside the project it names, but cannot
 * hide another one. Only the Windows volume root is case-normalized.
 *
 * @evidence contracts/common.md#principled-implementation Resolves the path and delegates volume-root normalization to filesystemPathIdentityKey without fabricating directory case folding.
 * @evidence contracts/common.md#clear-and-simple-design One shared helper guarantees main-process baselines and worker recorders compare project paths under the same key rule.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Never lowercases non-volume path segments or guesses OS case sensitivity.
 * @evidence contracts/common.md#meaningful-documentation Explains why only the Windows volume root is normalized while native name case stays intact.
 * @evidence contracts/portability.md#os-neutral-implementation Uses Node path.resolve and ttsc/path-identity without ad-hoc platform string slicing.
 * @evidence contracts/performance.md#efficient-algorithms Linear in path length with no filesystem I/O.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure path-string canonicalization with no shared cache.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Returns a string and retains no state.
 */
export function snapshotPathKey(file: string): string {
  return filesystemPathIdentityKey(path.resolve(file));
}

/**
 * Prepare the snapshot for a new run. Called from `withTtsc` before any worker
 * exists: creates the main snapshot (fresh epoch id) when missing or corrupt,
 * compacts leftover worker files into it, and sweeps unparseable worker files
 * plus crash-leftover temp files. Concurrent config processes are serialized; a
 * contender takes a non-reusable run token instead of racing the mutable main
 * rewrite. An unparseable worker file's recordings are unrecoverable, so its
 * removal mints a fresh epoch id — every key that might have depended on the
 * lost recordings is soundly orphaned, and later runs stabilize instead of
 * degrading to a nonce forever. A failed rewrite leaves a recovery document
 * outside the snapshot directory and returns a non-reusable run token. The
 * token crosses bundle and process boundaries, so `getCacheKey` degrades to a
 * nonce even when neither snapshot location can persist the failure and an old
 * main later reappears.
 *
 * Compaction reads the accumulated worker and recovery documents and unions
 * their recorded paths. Workers have unique names; completed observations are
 * published before removal. Locked claimed files remain until a later retry.
 * Old temporary files, run baselines and the locks of earlier versions are
 * swept by age. The main snapshot of a Metro run holds the delivered projects
 * outside its walk: every one whose config exists, because dropping it would
 * move the key of an unchanged project, and at most {@link ABSENT_PROJECT_LIMIT}
 * whose config is gone. More absent ones are all dropped under a new epoch, so
 * one that returns with other root files reaches no result stored before
 * (samchon/ttsc#2680). A main file of another format version is replaced by an
 * empty one under a new epoch, so a list that an earlier version kept leaves
 * the disk at the first start (samchon/ttsc#3627).
 *
 * `operations` is the write boundary of the compaction; the default writes
 * through `node:fs`, and a test passes its own to record the directory after
 * each change.
 *
 * @evidence contracts/common.md#principled-implementation
 *   Compaction runs under one directory lock, reads worker and recovery files
 *   before the main snapshot, publishes atomically and degrades contention,
 *   corruption or persistence failure to a non-reusable run token.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   One startup boundary owns compaction, epoch rotation and stale-artifact
 *   cleanup while delegating document parsing and lock fencing to dedicated
 *   helpers.
 *
 * @evidence contracts/performance.md#efficient-algorithms
 *   Compaction runs once per Metro config start, taking O(files + projects)
 *   reads and one sorted union write. Contention degrades immediately without
 *   waiting loops.
 *
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   Preserves the main epoch id when no corruption, recovery or absent-project
 *   eviction occurred, letting healthy restarts reuse cached Metro outputs.
 *
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   Sweeps claimed workers, recovery records, aged temp files, old baselines
 *   and stale locks; releases the compaction lock in a finally block and
 *   bounds absent-project retention to ABSENT_PROJECT_LIMIT.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Never reuses an old epoch id after corruption or failed persistence, and
 *   never deletes young temp files belonging to concurrent processes.
 *
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Node join, mkdir, rename and rm implement native cache paths.
 *   Windows-locked files remain represented for a later removal attempt.
 *   DirectoryLock owns what the systems do differently about a held directory
 *   and an ended holder. No fs method is patched.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   The native JSDoc explains new-run preparation, contention, epoch
 *   rotation, recovery storage and nonreusable tokens. Checked against the
 *   documentation skill: separate paragraphs state the contract and why its
 *   nonobvious boundary matters; field comments retain their own useful facts.
 */
export function prepareSnapshot(
  projectRoot: string | undefined,
  operations: SnapshotWriteOperations = fs,
): string {
  return hostSnapshotStore.prepareSnapshot(projectRoot, operations);
}

function prepareSnapshotWithHealth(
  unhealthySnapshots: Set<string>,
  projectRoot: string | undefined,
  operations: SnapshotWriteOperations,
): string {
  const base = resolveFingerprintBase(projectRoot);
  const runId = randomBytes(16).toString("hex");
  let reusable = true;
  let pending: SnapshotDocument = { projects: [], version: SNAPSHOT_VERSION };
  let compactionLock: SnapshotCompactionLock | undefined;
  try {
    // A nonexistent base can never be a working Metro setup (Metro verifies
    // the project root exists), so preparing a snapshot there would only
    // materialize directory trees at arbitrary paths.
    if (!fs.existsSync(base)) {
      return runId;
    }
    const directory = snapshotDirectory(base);
    operations.mkdirSync(directory, { recursive: true });
    const held = acquireSnapshotCompactionLock(directory, operations);
    compactionLock = held;
    if (held === undefined) {
      // Another Metro config process is already rewriting the mutable main
      // snapshot. It owns all pending worker documents, while this run takes a
      // private nonce and therefore cannot reuse or publish under a stale key.
      return `${NON_REUSABLE_RUN_PREFIX}${runId}`;
    }
    // Read the worker files strictly before the main file. The lock keeps
    // another compactor from claiming or deleting a file during these reads,
    // and a vanished name still forces a fresh listing.
    claimWorkerFiles(directory, operations);
    const recovery = readUnhealthySnapshots(base);
    const workers = readWorkerFiles(directory);
    if (!recovery.readable || !workers.readable) {
      throw new Error("Unable to enumerate Metro snapshot state.");
    }
    const main = readMainDocument(directory);
    const projects = new Set(main?.projects ?? []);
    for (const entry of [
      ...recovery.entries,
      ...uncompactedWorkerEntries(workers, main),
    ]) {
      for (const project of entry.projects) projects.add(project);
    }
    // Every claimed file present is recorded before any is removed, so one
    // whose removal fails, or a compactor that stops between the two, leaves a
    // file the next compaction knows it already merged.
    const compacted = workers.paths
      .filter(isClaimedWorkerSnapshot)
      .map((file) => path.basename(file))
      .sort();
    // A key walks a recorded project only while its config exists, so an absent
    // one adds nothing to a key. It may still return with other root files, and
    // a result stored before that names none of them. Forgetting it therefore
    // takes a new epoch. That costs this start nothing: more absent ones than
    // last time means a project left the key, which moved anyway.
    const absent: string[] = [];
    for (const project of projects) {
      if (!fs.existsSync(project)) absent.push(project);
    }
    const forgetting = absent.length > ABSENT_PROJECT_LIMIT;
    if (forgetting) for (const project of absent) projects.delete(project);
    const recovering =
      forgetting ||
      unhealthySnapshots.has(snapshotPathKey(base)) ||
      recovery.paths.length !== 0 ||
      recovery.corruptPaths.length !== 0;
    pending = {
      ...(compacted.length !== 0 ? { compacted } : {}),
      id:
        !recovering && workers.corruptPaths.length === 0
          ? (main?.id ?? randomBytes(16).toString("hex"))
          : randomBytes(16).toString("hex"),
      projects: [...projects].sort(),
      version: SNAPSHOT_VERSION,
    };
    held.publish(path.join(directory, MAIN_SNAPSHOT), pending);
    const remove = (file: string): void => {
      held.assert();
      try {
        operations.rmSync(file, { force: true, recursive: true });
      } catch {
        // A locked file stays for a later compaction. The main snapshot names
        // claimed workers it merged, so readers do not replay them.
      }
    };
    for (const file of workers.paths)
      if (isClaimedWorkerSnapshot(file)) remove(file);
    for (const file of workers.corruptPaths)
      if (isClaimedWorkerSnapshot(file)) remove(file);
    for (const file of recovery.paths) remove(file);
    for (const file of recovery.corruptPaths) remove(file);
    for (const file of iterateAbandonedFiles(directory)) remove(file);
    const remainingRecovery = readUnhealthySnapshots(base);
    if (
      remainingRecovery.readable &&
      remainingRecovery.paths.length === 0 &&
      remainingRecovery.corruptPaths.length === 0
    ) {
      unhealthySnapshots.delete(snapshotPathKey(base));
    }
  } catch {
    reusable = false;
    try {
      persistUnhealthySnapshot(unhealthySnapshots, base, pending, operations);
    } catch {
      // The returned token carries the failure when neither on-disk location
      // can. No consumer may turn that token into a reusable cache key.
    }
  } finally {
    if (compactionLock !== undefined) {
      try {
        compactionLock.release();
      } catch {
        reusable = false;
        try {
          persistUnhealthySnapshot(
            unhealthySnapshots,
            base,
            pending,
            operations,
          );
        } catch {
          // The returned non-reusable token remains the final safety boundary.
        }
      }
    }
  }
  return reusable ? runId : `${NON_REUSABLE_RUN_PREFIX}${runId}`;
}

/**
 * Read the unioned snapshot state, or `undefined` when the main snapshot is
 * missing, any snapshot file is corrupt (a torn or foreign write means the
 * recorded set cannot be trusted, so the caller degrades to a nonce), or a
 * concurrent compaction keeps renaming worker files so the listing never
 * settles or a compaction lock stays held.
 *
 * `operations` is the read boundary (existence, listing, file text and the
 * pause between passes); the default reads the real filesystem, and a test
 * passes its own to interleave a compaction with a listing. A pass is retried
 * at most {@link SNAPSHOT_LISTING_ATTEMPTS} (8) times with a 5 ms pause between
 * passes, so a held lock costs a call at most about 40 ms before the state is
 * reported untrusted; the retry is bounded and holds no resource between
 * passes.
 *
 * The result contains the epoch identity and the sorted absolute paths of the
 * recorded projects. It does not look at the projects themselves; the
 * fingerprint operation walks them. Reading costs the number and size of
 * snapshot files; worker files are read before the main file so concurrent
 * compaction cannot drop an observation.
 *
 * @evidence contracts/common.md#principled-implementation
 *   Reads worker files strictly before the main file, fences each pass against
 *   an active compaction lock or main rewrite, and degrades missing, corrupt
 *   or recovery-pending state to undefined.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   One reader returns the validated unioned SnapshotState or undefined,
 *   separating snapshot observation from project-tree fingerprinting.
 *
 * @evidence contracts/performance.md#efficient-algorithms
 *   Reading costs document bytes plus Set insertion and final path sorting.
 *   The compacted-name Set avoids replay and avoids a linear search per worker.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   This read must observe new worker publications; it coordinates no cache
 *   between calls. Cross-run reuse belongs to computeProjectFingerprint.
 *
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   Returned snapshot data transfers to the caller. This reader retains no
 *   state or handle after synchronous reads finish.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Unknown, corrupt or recovery-pending state returns undefined, never an
 *   invented complete empty set.
 *
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Node path and fs read native snapshot locations. Locked or unreadable
 *   directory/documents invalidate the proof on all supported OSes; sorted
 *   lexical paths remain values, not shell arguments.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   The native JSDoc explains unioned snapshot fields, read ordering and the
 *   undefined result for untrusted state. Checked against the documentation
 *   skill: separate paragraphs state the contract and why its nonobvious
 *   boundary matters; field comments retain their own useful facts.
 */
export function readSnapshotState(
  base: string,
  operations: SnapshotReadOperations = HOST_SNAPSHOT_READ_OPERATIONS,
): SnapshotState | undefined {
  return hostSnapshotStore.readSnapshotState(base, operations);
}

function readSnapshotStateWithHealth(
  unhealthySnapshots: Set<string>,
  base: string,
  operations: SnapshotReadOperations,
): SnapshotState | undefined {
  const directory = snapshotDirectory(base);
  const lock = heldCompactionLock(directory);
  // A directory listing taken while another process renames entries of that
  // same directory is not guaranteed to return each renamed entry once: POSIX
  // leaves it unspecified and NTFS orders entries by name, so a claimed worker
  // file can appear under neither name, with its projects not yet in the main
  // file. A compaction holds the lock from its first claim until after it
  // publishes the main file, so a pass counts only when no lock existed before
  // or after it and the main file read the same on both sides. A compaction
  // wholly inside the pass still changes the main file it publishes.
  for (let attempt = 0; attempt < SNAPSHOT_LISTING_ATTEMPTS; ++attempt) {
    if (!operations.existsSync(lock)) {
      const before = readMainText(directory, operations);
      const state = readSnapshotStateOnce(unhealthySnapshots, base, operations);
      if (
        !operations.existsSync(lock) &&
        readMainText(directory, operations) === before
      ) {
        return state;
      }
    }
    operations.pause(SNAPSHOT_PAUSE_MS);
  }
  return undefined;
}

/** The main snapshot's text, or `undefined` when it cannot be read. */
function readMainText(
  directory: string,
  operations: SnapshotReadOperations,
): string | undefined {
  try {
    return operations.readFileSync(path.join(directory, MAIN_SNAPSHOT), "utf8");
  } catch {
    return undefined;
  }
}

function readSnapshotStateOnce(
  unhealthySnapshots: Set<string>,
  base: string,
  operations: SnapshotReadOperations,
): SnapshotState | undefined {
  if (unhealthySnapshots.has(snapshotPathKey(base))) {
    return undefined;
  }
  const recovery = readUnhealthySnapshots(base, operations);
  if (
    !recovery.readable ||
    recovery.paths.length !== 0 ||
    recovery.corruptPaths.length !== 0
  ) {
    return undefined;
  }
  const directory = snapshotDirectory(base);
  // Worker files strictly before the main file.
  const workers = readWorkerFiles(directory, operations);
  if (!workers.readable || workers.corruptPaths.length !== 0) {
    return undefined;
  }
  const main = readMainDocument(directory, operations);
  if (main === undefined || typeof main.id !== "string") {
    return undefined;
  }
  const projects = new Set(main.projects);
  for (const entry of uncompactedWorkerEntries(workers, main)) {
    for (const project of entry.projects) projects.add(project);
  }
  return { id: main.id, projects: [...projects].sort() };
}

/**
 * Recorder held by each Metro worker. It persists the delivered projects its
 * run's key did not walk, so the next key walks them (samchon/ttsc#2680).
 * Everything else a delivery depends on stays with its result: the inputs, the
 * environment reads and the volatility travel in the evidence that the wrapped
 * cache stores verify (samchon/ttsc#2138).
 *
 * `runId` selects the baseline that names the walked projects. Without a run
 * identity, or with a baseline that cannot be read, no walk is proven and every
 * delivered project is recorded.
 *
 * The recorder keeps one path per project it delivers for the lifetime of its
 * worker. A new project publishes the whole set once and a known one writes
 * nothing. A failed write remains dirty for retry and tries recovery storage.
 * If both stores fail, a reusable run throws rather than publishing output
 * backed by a lost record.
 *
 * `operations` is the write boundary of both stores; the default writes through
 * `node:fs`.
 *
 * @evidence contracts/common.md#principled-implementation
 *   The immutable run baseline of the main process says which projects the key
 *   walked, and the recorder persists the others. One cumulative atomic
 *   document holds them, with recovery storage and AggregateError when a
 *   reusable run cannot persist either record.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   One worker closure owns one set of projects per base. flush owns
 *   durability, so the first write and its retry share one failure policy.
 *
 * @evidence contracts/performance.md#efficient-algorithms
 *   A delivery costs two Set lookups. A new project serializes the recorded
 *   set, whose size is the number of unwalked projects.
 *
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   Each base loads its immutable run baseline once and shares it across
 *   deliveries. A delivery of a known project writes nothing.
 *
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   The worker owns the maps until termination, one path per project it
 *   delivers. Persisted files transfer to the next preparation's compactor. No
 *   native handle remains open.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   An unproven walk records the project instead of assuming that the key
 *   covers it.
 *
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Node resolve/join and atomic rename use native paths; unique PID/random
 *   worker names separate publishers. Windows-locked claims remain readable
 *   until later compaction, and persistence failures follow the same reuse
 *   withdrawal contract. No foreign filesystem or process method is replaced.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   The native JSDoc explains what is recorded and what is not, the role of the
 *   run baseline, the lifetime of the state and failure ownership.
 */
export function createSnapshotRecorder(
  runId?: string,
  operations: SnapshotWriteOperations = fs,
): {
  /**
   * Record the project of one delivery, resolved once per transform through
   * `resolveProjectView`.
   */
  record: (props: { project: TtscMetroProjectView }) => void;
} {
  return hostSnapshotStore.createSnapshotRecorder(runId, operations);
}

function createSnapshotRecorderWithHealth(
  unhealthySnapshots: Set<string>,
  runId: string | undefined,
  operations: SnapshotWriteOperations,
): {
  record: (props: { project: TtscMetroProjectView }) => void;
} {
  const suffix = `${process.pid.toString(36)}-${randomBytes(6).toString("hex")}`;
  interface BaseState {
    /** Whether `projects` holds a path no store has accepted yet. */
    dirty: boolean;

    /** Delivered projects outside the key's walk, keyed by snapshotPathKey. */
    projects: Map<string, string>;

    /** Snapshot keys of the projects the run's key walked. */
    walked: ReadonlySet<string>;
  }
  const states = new Map<string, BaseState>();

  function stateFor(base: string): BaseState {
    const baseKey = snapshotPathKey(base);
    let state = states.get(baseKey);
    if (state === undefined) {
      state = {
        dirty: false,
        projects: new Map(),
        walked: new Set(
          runId === undefined ? [] : readKeyBaseline(base, runId)?.projects,
        ),
      };
      states.set(baseKey, state);
    }
    return state;
  }

  function flush(base: string, state: BaseState): void {
    if (!state.dirty) {
      return;
    }
    const document: SnapshotDocument = {
      projects: [...state.projects.values()].sort(),
      version: SNAPSHOT_VERSION,
    };
    try {
      const directory = snapshotDirectory(base);
      operations.mkdirSync(directory, { recursive: true });
      writeSnapshotDocument(
        path.join(directory, `${WORKER_SNAPSHOT_PREFIX}${suffix}.json`),
        document,
        operations,
      );
      // Cleared only on success so a transient write failure retries on the
      // next recording instead of silently dropping the observed state.
      state.dirty = false;
    } catch (snapshotError) {
      try {
        persistUnhealthySnapshot(
          unhealthySnapshots,
          base,
          document,
          operations,
        );
      } catch (recoveryError) {
        // A reusable run id proves that the main process authorized a cache
        // key. The explicit nonce token is different: it guarantees that this
        // run's output cannot be reused, so losing its observation is safe.
        if (
          isReusableSnapshotRunId(runId) ||
          (runId === undefined && hasReadableMainSnapshot(base))
        ) {
          throw new AggregateError(
            [snapshotError, recoveryError],
            "Unable to persist a Metro snapshot observation or its recovery record.",
          );
        }
      }
    }
  }

  return {
    record({ project }) {
      const state = stateFor(project.base);
      const tsconfig = path.resolve(project.tsconfig);
      const key = snapshotPathKey(tsconfig);
      if (!state.projects.has(key) && !state.walked.has(key)) {
        state.projects.set(key, tsconfig);
        state.dirty = true;
      }
      flush(project.base, state);
    },
  };
}

/**
 * Persist a failed observation where a read-only snapshot directory cannot hide
 * it.
 */
function persistUnhealthySnapshot(
  unhealthySnapshots: Set<string>,
  base: string,
  document: SnapshotDocument,
  operations: SnapshotWriteOperations,
): void {
  markUnhealthySnapshot(unhealthySnapshots, snapshotPathKey(base));
  const directory = snapshotCacheDirectory(base);
  operations.mkdirSync(directory, { recursive: true });
  writeSnapshotDocument(
    path.join(
      directory,
      `${UNHEALTHY_SNAPSHOT_PREFIX}${process.pid.toString(36)}-${randomBytes(8).toString("hex")}.json`,
    ),
    document,
    operations,
  );
}
