/**
 * Persisted delivered-project snapshot storage, compaction, locking, and worker
 * recording for `@ttsc/metro`.
 */
import { BoundedMap, WireSchema } from "@ttsc/unplugin/api";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DirectoryLock } from "ttsc/internal/lock";
import { filesystemPathIdentityKey } from "ttsc/path-identity";

import type { SnapshotReadOperations } from "./SnapshotReadOperations";
import type { SnapshotWriteOperations } from "./SnapshotWriteOperations";
import type { TtscMetroProjectView } from "./TtscMetroProjectView";
import { hasErrorCode } from "./hasErrorCode";
import { stableStringify } from "./stableStringify";

/** Bumped when the snapshot JSON shape changes; mismatches read as corrupt. */
const SNAPSHOT_VERSION = 8;

/**
 * Snapshot directory segments under the fingerprint base directory. `ttsc
 * clean` removes the parent, `metro`, with the recovery documents in it.
 */
const SNAPSHOT_DIRECTORY = [
  "node_modules",
  ".cache",
  "ttsc",
  "metro",
  "snapshot",
];

/** Recovery-document prefix in the parent of the snapshot directory. */
const UNHEALTHY_SNAPSHOT_PREFIX = "unhealthy-";

/** Main snapshot file name (epoch id + compacted recorded projects). */
const MAIN_SNAPSHOT = "graph-inputs.json";

/** Worker snapshot file prefix; each worker appends a unique suffix. */
const WORKER_SNAPSHOT_PREFIX = "graph-inputs.worker-";

/** Prefix used after a compactor atomically claims an immutable worker file. */
const CLAIMED_WORKER_SNAPSHOT_PREFIX = "graph-inputs.worker-claimed-";

/**
 * Listing passes a reader repeats while a listed snapshot name keeps vanishing
 * before it can be read. Each repeat needs another compactor to rename or
 * remove a file, so exhausting the bound means the directory is not settling
 * and the state cannot be proven.
 */
const SNAPSHOT_LISTING_ATTEMPTS = 8;

/** The wait between two passes, in which a compaction elsewhere can finish. */
const SNAPSHOT_PAUSE_MS = 5;

const HOST_SNAPSHOT_READ_OPERATIONS: SnapshotReadOperations = {
  existsSync: (file) => fs.existsSync(file),
  readFileSync: (file, encoding) => fs.readFileSync(file, encoding),
  readdirSync: (directory) => fs.readdirSync(directory),
  pause: (milliseconds) => {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
  },
};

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
 * How many recorded projects without a config the main snapshot keeps. Below
 * it, a project that returns with its branch finds its results again.
 */
const ABSENT_PROJECT_LIMIT = 32;

/** Cache-key baseline file prefix, one immutable identity per Metro run. */
const KEY_BASELINE_PREFIX = "key-baseline-";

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

/** Serialized shape of the main and worker snapshot files. */
interface SnapshotDocument {
  /**
   * The claimed worker files this main snapshot already holds, by name. A
   * compaction removes each claimed file after merging it, and a removal can
   * fail (a Windows process holding the file); what stays behind is merged
   * again by no one. Present only on the main snapshot.
   */
  compacted?: string[];

  /** The epoch id. Present only on the main snapshot. */
  id?: string;

  /** Unwalked delivered project configs, as in {@link SnapshotState}. */
  projects: string[];

  version: number;
}

/** What one Metro run's workers need to know of its key. */
interface KeyBaselineDocument {
  /** Snapshot keys of the tsconfigs whose projects the static key walked. */
  projects: string[];

  runId: string;
  version: number;
}

/** Snapshot documents discovered during one directory scan. */
interface SnapshotDocuments {
  corruptPaths: string[];
  entries: SnapshotDocument[];
  paths: string[];
  readable: boolean;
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
 * True iff `values` is strictly sorted in UTF-16 code-unit order (unique &
 * sorted).
 */
function isStrictlySortedStrings(values: readonly string[]): boolean {
  for (let i = 1; i < values.length; i++) {
    if (!(values[i - 1]! < values[i]!)) return false;
  }
  return true;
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
 * each change a concurrent reader could meet.
 *
 * @evidence contracts/common.md#principled-implementation
 *   Node filesystem APIs atomically publish complete snapshot documents, and
 *   DirectoryLock admits one compaction. Worker claims are merged before
 *   deletion; retained claims are identified in the main document to prevent
 *   replay. Contention or failed persistence returns a private nonreusable
 *   token.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   Preparation owns one lock-protected main rewrite. Helpers separate worker
 *   claims, document parsing, atomic publication and recovery storage, so
 *   concurrent readers can use the same persisted protocol.
 *
 * @evidence contracts/performance.md#efficient-algorithms
 *   Sets union recorded paths in time proportional to document paths, then
 *   sorting gives deterministic output. Each claimed worker is merged once;
 *   readdir and document parsing remain necessary to find pending publishers.
 *
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   The main document records claimed worker names before removal, preventing
 *   locked files from replaying completed compaction. The epoch survives only
 *   trusted observations; corrupt or lost evidence rotates it.
 *
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   Preparation owns its compaction lock and releases it in finally. Claimed
 *   workers and recovery files are removed after publication; failed removals
 *   stay represented for retry. The lock collects what ended holders left in
 *   it. Temporary files, locks of earlier versions and baselines have age
 *   sweeps. Recorded projects are bounded by the configs that exist and a fixed
 *   number of absent ones; dropping those rotates the epoch, so no evidence is
 *   erased under a key. In-process unhealthy base tracking is bounded to 64
 *   bases.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Retries serve locked-file/recovery contracts rather than masking an
 *   uncorrected successful-state assumption.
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
    // Read the worker files strictly before the main file (see the module doc
    // comment). The lock keeps another compactor from claiming or deleting a
    // file during these reads, and a vanished name still forces a fresh listing.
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

/** The compaction lock while its holder rewrites the main snapshot. */
interface SnapshotCompactionLock {
  /**
   * Throw once another process took the lock. A holder that slept calls it
   * directly before each file it removes. A takeover between the call and that
   * one removal does no harm: the names of merged files are unique, and what
   * they recorded is in the successor's document or in what this holder keeps.
   */
  assert: () => void;

  /**
   * Replace `file` with `document`, or throw when the lock is no longer this
   * holder's. The document is written inside the held generation and renamed
   * from there. Losing the lock moves the generation away, so a holder that
   * slept until then has nothing left to rename.
   */
  publish: (file: string, document: SnapshotDocument) => void;

  /** Release the lock, or throw when it is no longer this holder's. */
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
 */
function acquireSnapshotCompactionLock(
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

/** The place that exists exactly while a compaction holds the lock. */
function heldCompactionLock(directory: string): string {
  return path.join(directory, SNAPSHOT_COMPACTION_LOCK, DirectoryLock.CURRENT);
}

/**
 * What killed processes left, swept at compaction: temp files of the atomic
 * writer, those of recovery documents in the parent directory, and the locks of
 * earlier versions in every state. Only entries older than a day qualify: a
 * young one may belong to a live process in a concurrently running Metro
 * instance, and deleting its temp file mid-write would silently drop its
 * recordings. Run baselines follow by their own age.
 */
function* iterateAbandonedFiles(directory: string): Iterable<string> {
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
  for (const name of fs.readdirSync(directory).filter(selects)) {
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
 * outstanding documents plus their unioned paths.
 *
 * @evidence contracts/common.md#principled-implementation
 *   Strict snapshot parsing and Set union read worker documents before the
 *   main publication, retaining every recorded project without replaying
 *   already compacted claims. This is the owned persisted protocol, not a
 *   separate compiler dependency model.
 *   A pass is accepted only when no compaction lock existed before or after
 *   it and the main file is unchanged, because a listing concurrent with a
 *   rename can return the renamed entry under neither name.
 *   The read boundary is an optional parameter, so the interleaving can be
 *   driven deterministically while production reads the real filesystem.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   This reader validates persisted documents and unions their paths without
 *   walking a project. The fingerprint owner handles live validation;
 *   both reader and compactor share uncompacted-worker classification.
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
  // Worker files strictly before the main file — see the module doc comment.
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
 * Persist which projects one run's static key walked.
 *
 * @evidence contracts/common.md#principled-implementation Validates the reusable run identity, refuses to overwrite an existing baseline with different walked projects, and publishes atomically via temp-file rename.
 * @evidence contracts/common.md#clear-and-simple-design Single writer for immutable per-run key baselines consumed by worker snapshot recorders.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Rejects non-reusable run IDs and conflicting rewrites rather than silently replacing a live run's baseline.
 * @evidence contracts/common.md#meaningful-documentation States immutability and run-identity preconditions.
 * @evidence contracts/portability.md#os-neutral-implementation Uses Node path.join and atomic write-rename over the snapshot directory without shell commands.
 * @evidence contracts/performance.md#efficient-algorithms Serializes the walked project list once; idempotent re-checks compare canonical stringified arrays.
 * @evidence contracts/performance.md#reuse-equivalent-work Skips rewriting when the exact baseline for this runId is already persisted on disk.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Writes one immutable file per reusable run; prepareSnapshot sweeps baselines older than KEY_BASELINE_AGE_MS and retains no open handle.
 */
export function writeKeyBaseline(
  base: string,
  runId: string,
  projects: string[],
): void {
  if (!isReusableSnapshotRunId(runId)) {
    throw new Error("Invalid Metro snapshot run identity.");
  }
  const file = path.join(
    snapshotDirectory(base),
    `${KEY_BASELINE_PREFIX}${runId}.json`,
  );
  if (fs.existsSync(file)) {
    const existing = readKeyBaseline(base, runId);
    if (
      existing === undefined ||
      stableStringify(existing.projects) !== stableStringify(projects)
    ) {
      throw new Error("A Metro run attempted to replace its key baseline.");
    }
    return;
  }
  writeSnapshotDocument(file, { projects, runId, version: SNAPSHOT_VERSION });
}

/** Read only the immutable baseline belonging to this worker's run. */
function readKeyBaseline(
  base: string,
  runId: string,
): KeyBaselineDocument | undefined {
  if (!isReusableSnapshotRunId(runId)) {
    return undefined;
  }
  try {
    const value: unknown = JSON.parse(
      fs.readFileSync(
        path.join(
          snapshotDirectory(base),
          `${KEY_BASELINE_PREFIX}${runId}.json`,
        ),
        "utf8",
      ),
    );
    if (
      !WireSchema.isPlainRecord(value) ||
      Object.keys(value).length !== 3 ||
      value.version !== SNAPSHOT_VERSION ||
      value.runId !== runId ||
      !Array.isArray(value.projects) ||
      value.projects.some((entry) => typeof entry !== "string") ||
      !isStrictlySortedStrings(value.projects as string[])
    ) {
      return undefined;
    }
    return value as unknown as KeyBaselineDocument;
  } catch {
    return undefined;
  }
}

/** Whether a run token is allowed to authorize a reusable static key. */
function isReusableSnapshotRunId(runId: string | undefined): runId is string {
  return runId !== undefined && /^[a-f0-9]{32}$/.test(runId);
}

function snapshotDirectory(base: string): string {
  return path.join(base, ...SNAPSHOT_DIRECTORY);
}

function snapshotCacheDirectory(base: string): string {
  return path.dirname(snapshotDirectory(base));
}

function hasReadableMainSnapshot(base: string): boolean {
  const main = readMainDocument(snapshotDirectory(base));
  return main !== undefined && typeof main.id === "string";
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

function readUnhealthySnapshots(
  base: string,
  operations: SnapshotReadOperations = HOST_SNAPSHOT_READ_OPERATIONS,
): SnapshotDocuments {
  return readSnapshotFiles(
    snapshotCacheDirectory(base),
    UNHEALTHY_SNAPSHOT_PREFIX,
    operations,
  );
}

/**
 * Move each live worker document to a unique immutable name before reading it.
 * A concurrent worker publishes its next cumulative document at the original
 * name, so deleting the claimed copy after the main write can never erase a
 * newer observation. Claimed names still match the reader prefix, keeping the
 * worker-before-main visibility invariant during compaction.
 *
 * The caller holds the lock inside `directory`. A directory that is gone took
 * the lock along, and the failure ends the compaction.
 */
function claimWorkerFiles(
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

function isClaimedWorkerSnapshot(file: string): boolean {
  return path.basename(file).startsWith(CLAIMED_WORKER_SNAPSHOT_PREFIX);
}

/**
 * The worker observations the main snapshot does not hold yet: every worker
 * file except a claimed one it names as compacted, which a removal left
 * behind.
 */
function uncompactedWorkerEntries(
  workers: SnapshotDocuments,
  main: SnapshotDocument | undefined,
): SnapshotDocument[] {
  const compacted = new Set(main?.compacted ?? []);
  return workers.entries.filter(
    (_entry, index) => !compacted.has(path.basename(workers.paths[index]!)),
  );
}

/**
 * Read every worker snapshot file in `directory`. A file that disappears
 * mid-read was renamed by a compactor, so the directory is listed again and the
 * claimed copy is read under its new name; `readable` is false when the listing
 * never settles. A file that exists but does not parse is reported in
 * `corruptPaths` so readers can degrade to a nonce and the compactor can sweep
 * it.
 */
function readWorkerFiles(
  directory: string,
  operations: SnapshotReadOperations = HOST_SNAPSHOT_READ_OPERATIONS,
): {
  corruptPaths: string[];
  entries: SnapshotDocument[];
  paths: string[];
  readable: boolean;
} {
  return readSnapshotFiles(directory, WORKER_SNAPSHOT_PREFIX, operations);
}

function readSnapshotFiles(
  directory: string,
  prefix: string,
  operations: SnapshotReadOperations,
): SnapshotDocuments {
  // A name that vanishes between the listing and the read was renamed, not
  // necessarily merged: compaction claims a worker file under a new name well
  // before the merged main replaces the old one, so skipping the vanished name
  // would leave its projects in neither place the reader looks. List again until
  // one pass reads every name it listed. The claimed copy then appears under
  // its own name, and once the merged main is published and the claimed copy
  // removed the main read that follows holds its content.
  for (let attempt = 0; attempt < SNAPSHOT_LISTING_ATTEMPTS; ++attempt) {
    const documents = readSnapshotListing(directory, prefix, operations);
    if (documents !== undefined) {
      return documents;
    }
  }
  return { corruptPaths: [], entries: [], paths: [], readable: false };
}

/** One listing pass, or `undefined` when a listed name vanished before its read. */
function readSnapshotListing(
  directory: string,
  prefix: string,
  operations: SnapshotReadOperations,
): SnapshotDocuments | undefined {
  let names: string[];
  try {
    names = operations.readdirSync(directory);
  } catch (error) {
    return {
      corruptPaths: [],
      entries: [],
      paths: [],
      readable: hasErrorCode(error, "ENOENT"),
    };
  }
  const entries: SnapshotDocument[] = [];
  const paths: string[] = [];
  const corruptPaths: string[] = [];
  for (const name of names) {
    if (!name.startsWith(prefix) || !name.endsWith(".json")) {
      continue;
    }
    const file = path.join(directory, name);
    let text: string;
    try {
      text = operations.readFileSync(file, "utf8");
    } catch (error) {
      if (hasErrorCode(error, "ENOENT")) {
        return undefined;
      }
      corruptPaths.push(file);
      continue;
    }
    const parsed = parseSnapshotDocument(text);
    if (parsed === undefined) {
      corruptPaths.push(file);
      continue;
    }
    entries.push(parsed);
    paths.push(file);
  }
  return { corruptPaths, entries, paths, readable: true };
}

function readMainDocument(
  directory: string,
  operations: SnapshotReadOperations = HOST_SNAPSHOT_READ_OPERATIONS,
): SnapshotDocument | undefined {
  let text: string;
  try {
    text = operations.readFileSync(path.join(directory, MAIN_SNAPSHOT), "utf8");
  } catch {
    return undefined;
  }
  return parseSnapshotDocument(text);
}

function parseSnapshotDocument(text: string): SnapshotDocument | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const document = value as Record<string, unknown>;
  const keys = Object.keys(document).sort();
  const expectedKeys = ["projects", "version"];
  for (const optional of ["compacted", "id"]) {
    if (Object.prototype.hasOwnProperty.call(document, optional)) {
      expectedKeys.push(optional);
    }
  }
  expectedKeys.sort();
  if (
    stableStringify(keys) !== stableStringify(expectedKeys) ||
    document.version !== SNAPSHOT_VERSION ||
    !Array.isArray(document.projects) ||
    document.projects.some(
      (entry) =>
        typeof entry !== "string" ||
        !(path.posix.isAbsolute(entry) || path.win32.isAbsolute(entry)),
    ) ||
    !isStrictlySortedStrings(document.projects as string[]) ||
    (document.id !== undefined &&
      (typeof document.id !== "string" ||
        !/^[a-f0-9]{32}$/.test(document.id))) ||
    (document.compacted !== undefined &&
      (!Array.isArray(document.compacted) ||
        document.compacted.length === 0 ||
        document.compacted.some(
          (entry) =>
            typeof entry !== "string" ||
            path.basename(entry) !== entry ||
            !isClaimedWorkerSnapshot(entry),
        ) ||
        new Set(document.compacted).size !== document.compacted.length))
  ) {
    return undefined;
  }
  return {
    ...(Array.isArray(document.compacted)
      ? { compacted: document.compacted as string[] }
      : {}),
    ...(typeof document.id === "string" ? { id: document.id } : {}),
    projects: document.projects as string[],
    version: SNAPSHOT_VERSION,
  };
}

/**
 * Write a snapshot document atomically (temp file, then rename). The temp file
 * has a unique name beside `file` unless `via` names another. `via.permit` runs
 * between the two steps and throws to keep the present document.
 */
function writeSnapshotDocument(
  file: string,
  document: SnapshotDocument | KeyBaselineDocument,
  operations: SnapshotWriteOperations = fs,
  via?: { temp: string; permit: () => void },
): void {
  const temp = via?.temp ?? `${file}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    operations.writeFileSync(temp, JSON.stringify(document), "utf8");
    via?.permit();
    operations.renameSync(temp, file);
  } catch (error) {
    operations.rmSync(temp, { force: true });
    throw error;
  }
}
