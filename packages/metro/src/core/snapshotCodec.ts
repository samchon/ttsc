/**
 * Snapshot wire schema constants, document parsing/validation, and atomic
 * persistence helpers for `@ttsc/metro`.
 */
import { WireSchema } from "@ttsc/unplugin/api";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { SnapshotReadOperations } from "./SnapshotReadOperations";
import type { SnapshotWriteOperations } from "./SnapshotWriteOperations";
import { hasErrorCode } from "./hasErrorCode";
import { stableStringify } from "./stableStringify";

/** Bumped when the snapshot JSON shape changes; mismatches read as corrupt. */
export const SNAPSHOT_VERSION = 8;

/**
 * Snapshot directory segments under the fingerprint base directory. `ttsc
 * clean` removes the parent, `metro`, with the recovery documents in it.
 */
export const SNAPSHOT_DIRECTORY = [
  "node_modules",
  ".cache",
  "ttsc",
  "metro",
  "snapshot",
];

/** Recovery-document prefix in the parent of the snapshot directory. */
export const UNHEALTHY_SNAPSHOT_PREFIX = "unhealthy-";

/** Main snapshot file name (epoch id + compacted recorded projects). */
export const MAIN_SNAPSHOT = "graph-inputs.json";

/** Worker snapshot file prefix; each worker appends a unique suffix. */
export const WORKER_SNAPSHOT_PREFIX = "graph-inputs.worker-";

/** Prefix used after a compactor atomically claims an immutable worker file. */
export const CLAIMED_WORKER_SNAPSHOT_PREFIX = "graph-inputs.worker-claimed-";

/** Cache-key baseline file prefix, one immutable identity per Metro run. */
export const KEY_BASELINE_PREFIX = "key-baseline-";

/**
 * Listing passes a reader repeats while a listed snapshot name keeps vanishing
 * before it can be read. Each repeat needs another compactor to rename or
 * remove a file, so exhausting the bound means the directory is not settling
 * and the state cannot be proven.
 */
export const SNAPSHOT_LISTING_ATTEMPTS = 8;

/** Default host read boundary delegating directly to `node:fs`. */
export const HOST_SNAPSHOT_READ_OPERATIONS: SnapshotReadOperations = {
  existsSync: (file) => fs.existsSync(file),
  readFileSync: (file, encoding) => fs.readFileSync(file, encoding),
  readdirSync: (directory) => fs.readdirSync(directory),
  pause: (milliseconds) => {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
  },
};

/**
 * Serialized shape of the main and worker snapshot files.
 *
 * @evidence contracts/common.md#principled-implementation Declares exact versioned snapshot fields validated fail-closed on every read.
 * @evidence contracts/common.md#clear-and-simple-design One shared wire type represents main, worker, and recovery snapshot files.
 * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Pure data interface without executable logic.
 * @evidence contracts/common.md#meaningful-documentation Field comments distinguish main-only `id`/`compacted` fields from shared `projects` and `version`.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure interface carrying native absolute paths as strings.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Pure interface with no runtime computation.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure interface with no caching behavior.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Pure interface; callers own document instances.
 */
export interface SnapshotDocument {
  /**
   * The claimed worker files this main snapshot already holds, by name. A
   * compaction removes each claimed file after merging it, and a removal can
   * fail (a Windows process holding the file); what stays behind is merged
   * again by no one. Present only on the main snapshot.
   */
  compacted?: string[];

  /** The epoch id. Present only on the main snapshot. */
  id?: string;

  /** Unwalked delivered project configs. */
  projects: string[];

  version: number;
}

/**
 * What one Metro run's workers need to know of its key.
 *
 * @evidence contracts/common.md#principled-implementation Captures the exact versioned run baseline written by the main process and read by workers.
 * @evidence contracts/common.md#clear-and-simple-design Minimal three-field wire contract for per-run walked project keys.
 * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Pure data interface without executable logic.
 * @evidence contracts/common.md#meaningful-documentation States the meaning of walked project keys, runId, and schema version.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure interface carrying normalized path keys.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Pure interface with no runtime computation.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure interface with no caching behavior.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Pure interface; callers own document instances.
 */
export interface KeyBaselineDocument {
  /** Snapshot keys of the tsconfigs whose projects the static key walked. */
  projects: string[];

  runId: string;
  version: number;
}

/**
 * Snapshot documents discovered during one directory scan.
 *
 * @evidence contracts/common.md#principled-implementation Separates parsed entries, their paths, unparseable corrupt paths, and listing readability so callers fail closed on any unreadable or corrupt state.
 * @evidence contracts/common.md#clear-and-simple-design One scan result carries everything needed by both readers and compactors.
 * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Pure data interface without executable logic.
 * @evidence contracts/common.md#meaningful-documentation Field names directly express valid entries, corrupt files, and readability.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure interface carrying native file paths.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Pure interface with no runtime computation.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure interface with no caching behavior.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Pure interface; callers own returned arrays.
 */
export interface SnapshotDocuments {
  corruptPaths: string[];
  entries: SnapshotDocument[];
  paths: string[];
  readable: boolean;
}

/**
 * Whether a run token is allowed to authorize a reusable static key.
 *
 * @evidence contracts/common.md#principled-implementation Accepts only exact 32-character lowercase hexadecimal run identifiers, rejecting `nonce:` tokens and malformed strings.
 * @evidence contracts/common.md#clear-and-simple-design Single type-guard predicate shared across baseline reads, writes, and recorder recovery.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Rejects any prefix or extra characters rather than coercing tokens.
 * @evidence contracts/common.md#meaningful-documentation States exact authorization contract for reusable run IDs.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure regex check over ASCII strings.
 * @evidence contracts/performance.md#efficient-algorithms Constant-time 32-character pattern check.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure predicate with nothing to cache.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
 */
export function isReusableSnapshotRunId(
  runId: string | undefined,
): runId is string {
  return runId !== undefined && /^[a-f0-9]{32}$/.test(runId);
}

/**
 * Resolve the snapshot storage directory under `base`.
 *
 * @evidence contracts/common.md#principled-implementation Joins the canonical `SNAPSHOT_DIRECTORY` segments under the agreed base root.
 * @evidence contracts/common.md#clear-and-simple-design One path constructor shared by readers, writers, and locks.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Uses `path.join` without string concatenation or hardcoded separators.
 * @evidence contracts/common.md#meaningful-documentation States the directory purpose.
 * @evidence contracts/portability.md#os-neutral-implementation Uses Node `path.join` for native separators on every OS.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Fixed 5-segment path join.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure path join with nothing to cache.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Returns a string and retains nothing.
 */
export function snapshotDirectory(base: string): string {
  return path.join(base, ...SNAPSHOT_DIRECTORY);
}

/**
 * Resolve the parent Metro cache directory holding recovery documents.
 *
 * @evidence contracts/common.md#principled-implementation Derives the recovery directory directly as the parent of `snapshotDirectory(base)` so `ttsc clean` removes both together.
 * @evidence contracts/common.md#clear-and-simple-design Single parent-path helper avoiding duplicated segment lists.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Uses `path.dirname` on the canonical snapshot directory.
 * @evidence contracts/common.md#meaningful-documentation States the recovery parent directory role.
 * @evidence contracts/portability.md#os-neutral-implementation Uses Node `path.dirname` without hardcoded separators.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Constant path derivation.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure path derivation.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Returns a string and retains nothing.
 */
export function snapshotCacheDirectory(base: string): string {
  return path.dirname(snapshotDirectory(base));
}

/**
 * Whether `file` is a compactor-claimed worker snapshot file.
 *
 * @evidence contracts/common.md#principled-implementation Inspects only the basename prefix to identify immutable claimed copies.
 * @evidence contracts/common.md#clear-and-simple-design Single prefix check shared by compaction, parsing, and cleanup.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Checks exact basename prefix without substring matching across directory names.
 * @evidence contracts/common.md#meaningful-documentation States the claimed-file predicate.
 * @evidence contracts/portability.md#os-neutral-implementation Uses `path.basename` for native path handling.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Constant prefix test.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure predicate.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
 */
export function isClaimedWorkerSnapshot(file: string): boolean {
  return path.basename(file).startsWith(CLAIMED_WORKER_SNAPSHOT_PREFIX);
}

/**
 * Whether `base` currently has a readable main snapshot with a string epoch id.
 *
 * @evidence contracts/common.md#principled-implementation Parses the main snapshot document through `readMainDocument` and requires a string epoch id.
 * @evidence contracts/common.md#clear-and-simple-design Delegates parsing to `readMainDocument` rather than checking raw file existence.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Corrupt or version-mismatched main snapshots return false.
 * @evidence contracts/common.md#meaningful-documentation States the exact main-snapshot readability check.
 * @evidence contracts/portability.md#os-neutral-implementation Delegates native file reads to `readMainDocument`.
 * @evidence contracts/performance.md#efficient-algorithms Reads and parses the single main snapshot file once.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Checks current disk state at recovery-failure time.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains no handle or parsed object.
 */
export function hasReadableMainSnapshot(base: string): boolean {
  const main = readMainDocument(snapshotDirectory(base));
  return main !== undefined && typeof main.id === "string";
}

/**
 * Read recovery snapshot files placed outside the snapshot directory.
 *
 * @evidence contracts/common.md#principled-implementation Scans `snapshotCacheDirectory(base)` for `unhealthy-*` files through `readSnapshotFiles`.
 * @evidence contracts/common.md#clear-and-simple-design Thin wrapper binding the recovery directory and prefix to the shared listing reader.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Preserves corrupt and unreadable flags so callers degrade to nonces.
 * @evidence contracts/common.md#meaningful-documentation States the recovery scan target.
 * @evidence contracts/portability.md#os-neutral-implementation Delegates all reads to the supplied `SnapshotReadOperations`.
 * @evidence contracts/performance.md#efficient-algorithms Bounded listing passes over the recovery directory via `readSnapshotFiles`.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Must observe live recovery files on disk.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Transfers scan arrays to the caller and retains nothing.
 */
export function readUnhealthySnapshots(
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
 * Read every worker snapshot file in `directory`.
 *
 * A file that disappears mid-read was renamed by a compactor, so the directory
 * is listed again and the claimed copy is read under its new name; `readable`
 * is false when the listing never settles. A file that exists but does not
 * parse is reported in `corruptPaths` so readers can degrade to a nonce and the
 * compactor can sweep it.
 *
 * @evidence contracts/common.md#principled-implementation Retries unsettled listings up to `SNAPSHOT_LISTING_ATTEMPTS` and reports corrupt files explicitly.
 * @evidence contracts/common.md#clear-and-simple-design Binds `WORKER_SNAPSHOT_PREFIX` to `readSnapshotFiles`.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Never skips vanished or corrupt worker documents silently.
 * @evidence contracts/common.md#meaningful-documentation Explains rename retry and corrupt-path reporting.
 * @evidence contracts/portability.md#os-neutral-implementation Delegates all reads to `SnapshotReadOperations`.
 * @evidence contracts/performance.md#efficient-algorithms Bounded by `SNAPSHOT_LISTING_ATTEMPTS` times directory entries.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Observes fresh worker files on every call.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Transfers scan arrays to the caller and retains nothing.
 */
export function readWorkerFiles(
  directory: string,
  operations: SnapshotReadOperations = HOST_SNAPSHOT_READ_OPERATIONS,
): SnapshotDocuments {
  return readSnapshotFiles(directory, WORKER_SNAPSHOT_PREFIX, operations);
}

/**
 * Worker observations the main snapshot does not hold yet.
 *
 * Excludes claimed worker files already listed in `main.compacted` that a
 * previous removal left behind.
 *
 * @evidence contracts/common.md#principled-implementation Filters out only claimed worker filenames explicitly recorded in `main.compacted`.
 * @evidence contracts/common.md#clear-and-simple-design One Set lookup per scanned worker entry.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Unclaimed or unrecorded worker files are never dropped.
 * @evidence contracts/common.md#meaningful-documentation Explains why leftover claimed files are skipped once compacted.
 * @evidence contracts/portability.md#os-neutral-implementation Uses `path.basename` to match stored filenames across path formats.
 * @evidence contracts/performance.md#efficient-algorithms O(C + W) Set build and filter over compacted names and worker entries.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Call-local filter over freshly scanned worker documents.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Returns a fresh array and retains nothing.
 */
export function uncompactedWorkerEntries(
  workers: SnapshotDocuments,
  main: SnapshotDocument | undefined,
): SnapshotDocument[] {
  const compacted = new Set(main?.compacted ?? []);
  return workers.entries.filter(
    (_entry, index) => !compacted.has(path.basename(workers.paths[index]!)),
  );
}

/**
 * Read and parse the main snapshot document in `directory`.
 *
 * @evidence contracts/common.md#principled-implementation Reads `MAIN_SNAPSHOT` through `operations` and validates its wire schema via `parseSnapshotDocument`.
 * @evidence contracts/common.md#clear-and-simple-design Single main-document reader shared by compaction and state reads.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Unreadable or schema-invalid files return `undefined`.
 * @evidence contracts/common.md#meaningful-documentation States exact read-and-parse responsibility.
 * @evidence contracts/portability.md#os-neutral-implementation Uses `path.join` and the supplied `SnapshotReadOperations`.
 * @evidence contracts/performance.md#efficient-algorithms One file read and one schema parse.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Reads current disk state on demand.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains no handle or state.
 */
export function readMainDocument(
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

/**
 * Read only the immutable baseline belonging to this worker's run.
 *
 * Validates exact plain-record shape, exact key count, version, runId, array
 * type, string items, and strict UTF-16 code-unit sort order.
 *
 * @evidence contracts/common.md#principled-implementation Enforces `WireSchema.isPlainRecord`, exact three-key shape, schema version, runId match, and strictly sorted string array before returning.
 * @evidence contracts/common.md#clear-and-simple-design Single reader paired with `writeKeyBaseline`.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Any missing, corrupt, extra-key, or unsorted baseline returns `undefined` fail-closed.
 * @evidence contracts/common.md#meaningful-documentation States exact validation invariants.
 * @evidence contracts/portability.md#os-neutral-implementation Reads native path via `path.join` and UTF-8 decoding.
 * @evidence contracts/performance.md#efficient-algorithms Linear parse and validation over the walked-project list.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Worker recorders load their run baseline once per base.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Returns the parsed baseline and retains no handle.
 */
export function readKeyBaseline(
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

/**
 * Write a snapshot or baseline document atomically (temp file, then rename).
 *
 * The temp file has a unique name beside `file` unless `via` names another.
 * `via.permit` runs between the two steps and throws to keep the present
 * document.
 *
 * @evidence contracts/common.md#principled-implementation Stages full JSON text to a unique temp file before atomic rename and removes the temp file on any error.
 * @evidence contracts/common.md#clear-and-simple-design One atomic writer shared by main snapshots, worker snapshots, recovery documents, and key baselines.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Never overwrites target files in place and always honors `via.permit` before rename.
 * @evidence contracts/common.md#meaningful-documentation States atomic temp-rename protocol and `via.permit` lock fencing.
 * @evidence contracts/portability.md#os-neutral-implementation Delegates write, rename, and cleanup through `SnapshotWriteOperations`.
 * @evidence contracts/performance.md#efficient-algorithms One JSON serialization, one write, and one rename.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Atomic write helper with no cacheable result.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Removes failed temp files immediately and retains no descriptor.
 */
export function writeSnapshotDocument(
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

function isStrictlySortedStrings(values: readonly string[]): boolean {
  for (let i = 1; i < values.length; i++) {
    if (!(values[i - 1]! < values[i]!)) return false;
  }
  return true;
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

function parseSnapshotDocument(text: string): SnapshotDocument | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!WireSchema.isPlainRecord(value)) {
    return undefined;
  }
  const keys = Object.keys(value).sort();
  const expectedKeys = ["projects", "version"];
  for (const optional of ["compacted", "id"]) {
    if (Object.prototype.hasOwnProperty.call(value, optional)) {
      expectedKeys.push(optional);
    }
  }
  expectedKeys.sort();
  if (
    stableStringify(keys) !== stableStringify(expectedKeys) ||
    value.version !== SNAPSHOT_VERSION ||
    !Array.isArray(value.projects) ||
    value.projects.some(
      (entry) =>
        typeof entry !== "string" ||
        !(path.posix.isAbsolute(entry) || path.win32.isAbsolute(entry)),
    ) ||
    !isStrictlySortedStrings(value.projects as string[]) ||
    (value.id !== undefined &&
      (typeof value.id !== "string" || !/^[a-f0-9]{32}$/.test(value.id))) ||
    (value.compacted !== undefined &&
      (!Array.isArray(value.compacted) ||
        value.compacted.length === 0 ||
        value.compacted.some(
          (entry) =>
            typeof entry !== "string" ||
            path.basename(entry) !== entry ||
            !isClaimedWorkerSnapshot(entry),
        ) ||
        new Set(value.compacted).size !== value.compacted.length))
  ) {
    return undefined;
  }
  return {
    ...(Array.isArray(value.compacted)
      ? { compacted: value.compacted as string[] }
      : {}),
    ...(typeof value.id === "string" ? { id: value.id } : {}),
    projects: value.projects as string[],
    version: SNAPSHOT_VERSION,
  };
}
