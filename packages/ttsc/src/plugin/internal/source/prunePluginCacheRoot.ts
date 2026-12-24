import fs from "node:fs";
import path from "node:path";

import { LockHolder } from "../../../internal/LockHolder";
import { LockRecord } from "../../../internal/LockRecord";
import { SourceNativeRetirement } from "../../../internal/SourceNativeRetirement";
import { removeLockLeftovers } from "../../../internal/removeLockLeftovers";
import { CachePrunePolicy } from "./CachePrunePolicy";
import type { IPluginCachePruneOptions } from "./IPluginCachePruneOptions";
import { PluginBinaryUse } from "./PluginBinaryUse";
import type { PluginBuildLockLease } from "./PluginBuildLockLease";
import { PluginBuildLockOwner } from "./PluginBuildLockOwner";
import { PluginBuildLockProtocol } from "./PluginBuildLockProtocol";
import { SourceBuildCacheLayout } from "./SourceBuildCacheLayout";
import { acquirePluginBuildLock } from "./acquirePluginBuildLock";
import { inspectPluginBuildLock } from "./inspectPluginBuildLock";
import { isCacheCollectionDue } from "./isCacheCollectionDue";
import { reclaimPluginBuildLock } from "./reclaimPluginBuildLock";
import { releasePluginBuildLock } from "./releasePluginBuildLock";
import { removeStagingLeftovers } from "./removeStagingLeftovers";

/**
 * Attempt age/size-based eviction in the plugin binary cache.
 *
 * Normally once a day (unless `force`), entries unused for 30 days are eligible
 * for removal and, past a 2 GiB threshold, oldest eligible entries are removed
 * toward 80% of it (`CachePrunePolicy`). A target-sized cohort of recently used
 * entries, active builds and entries named in `protectedEntries` survive. When
 * the protected set alone keeps the root over the ceiling, the daily marker is
 * backdated so a later invocation becomes eligible after the protection window
 * instead of a day later. Failed removals, protected/live/unknown owners and
 * incomplete accounting can leave the cache above its thresholds indefinitely.
 * Exceptions are swallowed; native calls and delegated retries can still block
 * a build.
 *
 * A build names the binary it published in `added`. Its bytes are added to what
 * the last pass left, and the entries are read again only when the sum passes
 * the limit (samchon/ttsc#2794). A build killed between its publication and
 * this call leaves its binary uncounted until the daily pass.
 *
 * Payload deletion acquires the same v3 per-key lease as a builder. A task
 * retired while it was still running remains protected until its exact
 * release-owned completion or proven process absence. Old v2 clients use an
 * independent namespace, so their liveness check is conservative observation
 * rather than atomic cross-version serialization. Returned binaries have
 * independent process-reader reservations. Deletion inspects them under its key
 * lease and preserves live or unknown consumers, including after a producer has
 * completed and released its build lease.
 *
 * Pending, unknown or malformed native guards protect both payload and lock
 * history independently of owner PID or age. Older compiler versions do not
 * implement this protection and cannot safely share quarantined roots.
 *
 * Binary eviction preserves coordination roots. A v3 retired generation is
 * reclaimed only after its holder and every registered observer ended; their
 * tokens may otherwise still act on that generation. A later pass removes the
 * root itself, once its binary entry is gone and its history is empty, so a
 * superseded key leaves nothing behind. Older v2 generations have no observer
 * registry and remain untouched; current versions add none.
 *
 * Owners of another process table, such as a removed container, cannot be
 * probed. Their records stop protecting payloads and history after a month
 * (`PluginBuildLockOwner.expired`). Work that a killed process never published
 * goes at the same age (`removeLockLeftovers`, `removeStagingLeftovers`).
 *
 * @evidence contracts/common.md#principled-implementation Binary deletion acquires a v3 per-key lease and rechecks old v2 plus unfinished retired-task ownership; completed payload work and reusable fence history have distinct proofs, under the cooperating protocol's lifetime premises.
 * @evidence contracts/common.md#clear-and-simple-design Binary accounting and generation-history reclamation remain separate phases because their ownership lifetimes differ.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Old v2 capabilities are not assumed expired; unknown ownership defers reclamation instead of hiding protocol uncertainty under a timeout.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs distinguish target-sized recent protection, retry behavior and the later end of a coordination root.
 * @evidence contracts/portability.md#os-neutral-implementation Root and history-child lstat/realpath checks and payload Dirent selection use observed native kinds and spelling; these sequential observations do not pin pathnames against replacement. Native deletion failures defer eviction without assuming volume case policy.
 * @evidence contracts/performance.md#efficient-algorithms A root whose marker is recent costs one marker read, and after a build the size of one entry and one small record. Otherwise the age and size phases share one recursive payload metadata snapshot; two entry sorts add O(E log E) comparisons. Work includes entry/path text, native size/timestamp observations, explicit exclusions and repeated per-key owner/generation/observer/reader JSON and liveness scans, plus recursive deletion contents. Binary bytes are not read, but inaccessible size observations can undercount. Delegated lock inspection/retirement can retry without a deadline.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Producers and build locks establish valid binary reuse; this operation selects reclamation candidates.
 *
 * @evidence contracts/performance.md#bound-retention-and-release-resources Each deletion attempt owns one v3 lease with finally release/reporting; cleanup failure may retain ownership, and eligible native retries can block indefinitely. Inspection can publish process-lifetime observer records. Removal of payload/history is attempted, not guaranteed: live/unknown readers, protected entries, failures and old v2 history can retain bytes without a finite bound, while an unused coordination root ends with a later pass. Backdated markers only enable a later invocation.
 */
export function prunePluginCacheRoot(
  root: string,
  options: IPluginCachePruneOptions = {},
): void {
  try {
    const now = options.now ?? Date.now();
    const maxBytes = options.maxBytes ?? CachePrunePolicy.MAX_BYTES;
    const added = options.added;
    const due = isCacheCollectionDue(
      root,
      CachePrunePolicy.GC_MARKER_FILE,
      now,
      CachePrunePolicy.GC_INTERVAL_MS,
      options.force,
    );
    if (!due && added === undefined) return;
    options.onWork?.("resolve");
    const cacheRoot = SourceBuildCacheLayout.canonicalPluginCacheRoot(root);
    if (!due && addPluginCacheSize(cacheRoot, added!) <= maxBytes) return;
    const size = path.join(cacheRoot, PLUGIN_CACHE_SIZE_FILE);
    const marker = path.join(cacheRoot, CachePrunePolicy.GC_MARKER_FILE);
    // Emptied before the entries are read: a binary published meanwhile is
    // counted twice at worst, never missed.
    try {
      SourceBuildCacheLayout.replaceCacheMetadataFile(size, "");
    } catch {
      // The old lines only make the number too high.
    }
    options.onWork?.("snapshot");
    const remainingBytes = prunePluginCacheEntries(cacheRoot, {
      maxBytes,
      now,
      protectedEntries: canonicalPluginCacheProtectedEntries(cacheRoot, [
        ...(options.protectedEntries ?? []),
        ...(added === undefined ? [] : [added]),
      ]),
      protectedAgeMs:
        options.protectedAgeMs ?? CachePrunePolicy.PROTECTED_AGE_MS,
      targetBytes: options.targetBytes ?? CachePrunePolicy.TARGET_BYTES,
    });
    pruneLockRoots(cacheRoot, options.acquireRoot);
    removeStagingLeftovers(cacheRoot);
    const protectedAgeMs =
      options.protectedAgeMs ?? CachePrunePolicy.PROTECTED_AGE_MS;
    const markerTimestamp =
      remainingBytes > maxBytes
        ? now - CachePrunePolicy.GC_INTERVAL_MS + protectedAgeMs
        : now;
    try {
      appendPluginCacheSize(size, `=${markerTimestamp} ${remainingBytes}\n`);
    } catch {
      // The size stays unknown, so the next build collects again.
    }
    SourceBuildCacheLayout.replaceCacheMetadataFile(
      marker,
      `${markerTimestamp}\n`,
    );
  } catch {
    // Plugin-cache GC is opportunistic; builds still proceed when it fails.
  }
}

/**
 * File of the bytes the last pass left, `=<time of its marker> <bytes>`, and of
 * the binaries published since, `+<bytes>`. Each build and pass appends its own
 * line, so none loses that of another.
 */
const PLUGIN_CACHE_SIZE_FILE = ".gc-size";

/**
 * Count the published entry `added`, and return the size of the cache.
 *
 * The size is unknown, and so `Infinity`, when the entry or the file cannot be
 * read, and when no line belongs to the marker: another version of ttsc then
 * made the last pass and counted no binary. Two passes that overlap both leave
 * a line. The larger one is taken, since the pass that emptied the file last
 * saw every binary without a line.
 */
function addPluginCacheSize(root: string, added: string): number {
  try {
    const file = path.join(root, PLUGIN_CACHE_SIZE_FILE);
    appendPluginCacheSize(file, `+${directorySize(added, true)}\n`);
    const marker = fs.readFileSync(
      path.join(root, CachePrunePolicy.GC_MARKER_FILE),
      "utf8",
    );
    const lines = fs.readFileSync(file, "utf8").split("\n");
    if (lines.pop() !== "") return Infinity;
    let known = false;
    let left = 0;
    let published = 0;
    for (const line of lines) {
      const match = /^(?:\+|=(\d+) )(\d+)$/.exec(line);
      if (match === null) return Infinity;
      if (match[1] === undefined) published += Number(match[2]);
      else {
        known ||= `${match[1]}\n` === marker;
        left = Math.max(left, Number(match[2]));
      }
    }
    return known ? left + published : Infinity;
  } catch {
    return Infinity;
  }
}

/** Append one line, but never through a link to a file outside the cache. */
function appendPluginCacheSize(file: string, line: string): void {
  const stats = fs.lstatSync(file);
  if (!stats.isFile() || stats.nlink > 1)
    throw new Error(`ttsc: linked plugin cache size: ${file}`);
  fs.appendFileSync(file, line);
}

/** Resolve explicit GC exclusions without accepting aliases outside root. */
function canonicalPluginCacheProtectedEntries(
  root: string,
  entries: readonly string[],
): Set<string> {
  const protectedEntries = new Set<string>();
  for (const entry of entries) {
    const physical = fs.realpathSync.native(path.resolve(entry));
    if (path.dirname(physical) !== root) {
      throw new Error(
        `ttsc: protected plugin cache entry escaped root: ${entry}`,
      );
    }
    protectedEntries.add(physical);
  }
  return protectedEntries;
}

/** Evict unused binary entries and then oldest unprotected entries over budget. */
function prunePluginCacheEntries(
  root: string,
  options: {
    maxBytes: number;
    now: number;
    protectedAgeMs: number;
    protectedEntries: ReadonlySet<string>;
    targetBytes: number;
  },
): number {
  const remaining = collectPluginCacheEntries(root, options.now).filter(
    (entry) =>
      options.now - entry.lastUsedAt <= CachePrunePolicy.ENTRY_MAX_AGE_MS ||
      options.protectedEntries.has(entry.dir) ||
      !removeCacheEntry(entry),
  );
  let total = remaining.reduce((sum, entry) => sum + entry.size, 0);
  if (total <= options.maxBytes) {
    return total;
  }
  const protectedEntries = new Set<string>(options.protectedEntries);
  let protectedBytes = 0;
  for (const entry of [...remaining].sort(
    (a, b) => b.lastUsedAt - a.lastUsedAt,
  )) {
    if (options.now - entry.lastUsedAt > options.protectedAgeMs) break;
    if (protectedBytes + entry.size > options.targetBytes) continue;
    protectedEntries.add(entry.dir);
    protectedBytes += entry.size;
  }
  for (const entry of remaining.sort((a, b) => a.lastUsedAt - b.lastUsedAt)) {
    if (total <= options.targetBytes) {
      return total;
    }
    if (protectedEntries.has(entry.dir)) continue;
    if (removeCacheEntry(entry)) total -= entry.size;
  }
  return total;
}

/**
 * Protect an old v2 current owner unless its absence is established. Old
 * clients do not share the v3 acquisition transaction, so this observation
 * cannot provide atomic exclusion against a later old-client acquisition.
 */
function pluginCacheEntryHasLiveV2Build(entry: PluginCacheEntry): boolean {
  const current = path.join(`${entry.dir}.lock.v2`, "current");
  try {
    fs.lstatSync(current);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
  const generation = LockRecord.generation(current);
  return generation === null || !isPluginCacheTaskEnded(current, generation);
}

/**
 * Protect payloads of retired tasks that may still publish or delete.
 *
 * Exact release-owned completion ends payload activity without revoking the
 * independently retained fence. A live or uncertain holder without that witness
 * remains protected, even though current ownership has moved on.
 */
function pluginCacheEntryHasUnfinishedRetiredTask(lockDir: string): boolean {
  const protocolRoot =
    PluginBuildLockProtocol.pluginBuildLockProtocolDir(lockDir);
  const retired = path.join(
    protocolRoot,
    PluginBuildLockProtocol.PLUGIN_BUILD_LOCK_RETIRED_DIR,
  );
  if (!isOrdinaryCacheChild(protocolRoot, retired)) return true;
  try {
    for (const generation of fs.readdirSync(retired)) {
      const location = path.join(retired, generation);
      if (!isOrdinaryCacheChild(retired, location)) return true;
      if (PluginBuildLockOwner.taskComplete(location, generation)) continue;
      if (!isPluginCacheTaskEnded(location, generation)) return true;
    }
    return false;
  } catch {
    return true;
  }
}

/**
 * Whether the holder of the generation being reclaimed can be given up. A
 * syntactically valid but unrelated owner record cannot authorize payload or
 * history deletion; its generation and the immutable generation file must
 * identify this same task. A record a machine crash emptied proves the end of
 * its holder by itself (`LockRecord.lost`).
 */
function isPluginCacheTaskEnded(location: string, generation: string): boolean {
  if (!PluginBuildLockProtocol.isPluginBuildLockGeneration(generation))
    return false;
  const owner = PluginBuildLockOwner.read(location);
  return owner?.generation === generation &&
    LockRecord.generation(location) === generation
    ? PluginBuildLockOwner.expired(owner, location)
    : LockRecord.lost(location);
}

/** Binary-entry metadata used by one eviction pass. */
interface PluginCacheEntry {
  /** Ordinary binary-entry directory under the physical cache root. */
  dir: string;

  /** Last-use timestamp in milliseconds. */
  lastUsedAt: number;

  /** Recursively observed payload bytes. */
  size: number;
}

/** Snapshot ordinary binary directories separately from coordination roots. */
function collectPluginCacheEntries(
  root: string,
  now: number,
): PluginCacheEntry[] {
  const entries: PluginCacheEntry[] = [];
  let dirents: fs.Dirent[];
  try {
    dirents = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return entries;
  }
  for (const dirent of dirents) {
    if (
      !dirent.isDirectory() ||
      dirent.name.endsWith(".lock") ||
      dirent.name.includes(".lock.")
    ) {
      continue;
    }
    const dir = path.join(root, dirent.name);
    // An entry in use would otherwise keep a killed build's unfinished binary.
    // Read the use first: a removal renews the directory's own time.
    const lastUsedAt = readCacheEntryLastUsedAt(dir, now);
    removeStagingLeftovers(dir);
    entries.push({
      dir,
      lastUsedAt,
      size: directorySize(dir),
    });
  }
  return entries;
}

/** Read usage metadata, falling back to binary or directory timestamps. */
function readCacheEntryLastUsedAt(dir: string, now: number): number {
  const touched = SourceBuildCacheLayout.readTimestamp(
    path.join(dir, SourceBuildCacheLayout.CACHE_LAST_USED_FILE),
  );
  if (touched !== null) {
    return touched;
  }
  for (const name of ["plugin", "plugin.exe"]) {
    try {
      return fs.statSync(path.join(dir, name)).mtimeMs;
    } catch {}
  }
  try {
    return fs.statSync(dir).mtimeMs;
  } catch {
    return now;
  }
}

/**
 * Sum ordinary payload-file bytes without following listed symbolic entries.
 * What cannot be read counts as nothing, or throws when `strict`.
 */
function directorySize(dir: string, strict: boolean = false): number {
  let total = 0;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (strict) throw error;
    return total;
  }
  for (const entry of entries) {
    const file = path.join(dir, entry.name);
    try {
      if (entry.isDirectory()) {
        total += directorySize(file, strict);
      } else if (entry.isFile()) {
        total += fs.statSync(file).size;
      }
    } catch (error) {
      if (strict) throw error;
    }
  }
  return total;
}

/** Remove one binary payload while preserving independent lock capabilities. */
function removeCacheEntry(entry: PluginCacheEntry): boolean {
  const lockDir = `${entry.dir}.lock`;
  let lease: PluginBuildLockLease | null = null;
  try {
    // A key with a native guard is not acquired, and only its holder adds one.
    lease = acquireForRemoval(lockDir);
    if (
      lease === null ||
      pluginCacheEntryHasLiveV2Build(entry) ||
      pluginCacheEntryHasUnfinishedRetiredTask(lockDir) ||
      PluginBinaryUse.hasLiveOwners(entry.dir)
    ) {
      return false;
    }
    fs.rmSync(entry.dir, { recursive: true, force: true });
    if (fs.existsSync(entry.dir)) return false;
    return true;
  } catch {
    // Failed acquisition or native sharing errors defer optional eviction.
    return false;
  } finally {
    if (lease !== null) {
      try {
        releasePluginBuildLock(lockDir, lease);
      } catch {
        // Preserve generation history; never remove a successor to force GC.
      }
    }
  }
}

/**
 * Reclaim v3 tombstones only when their owner and every registered observer
 * ended, with the holder file a killed release may have left. Missing,
 * malformed or unreadable ownership is retained. v2 has no observer registry
 * and cannot supply this proof. Unpublished work of killed processes goes with
 * them, and so does a root nobody needs any more
 * ({@link removeUnusedLockRoot}).
 */
function pruneLockRoots(
  root: string,
  acquireRoot: IPluginCachePruneOptions["acquireRoot"],
): void {
  removeLockLeftovers(root);
  let names: string[];
  try {
    names = fs.readdirSync(root);
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.endsWith(".lock.v3")) continue;
    const protocolRoot = path.join(root, name);
    if (!isOrdinaryCacheChild(root, protocolRoot)) continue;
    pruneRetiredLockGenerations(protocolRoot);
    removeUnusedLockRoot(protocolRoot, acquireRoot);
  }
}

/** Collect the history of one coordination root ({@link pruneLockRoots}). */
function pruneRetiredLockGenerations(protocolRoot: string): void {
  removeLockLeftovers(protocolRoot);
  const retired = path.join(
    protocolRoot,
    PluginBuildLockProtocol.PLUGIN_BUILD_LOCK_RETIRED_DIR,
  );
  if (!isOrdinaryCacheChild(protocolRoot, retired)) return;
  removeLockLeftovers(retired);
  let tombstones: string[];
  try {
    tombstones = fs.readdirSync(retired);
  } catch {
    return;
  }
  for (const tombstone of tombstones) {
    const location = path.join(retired, tombstone);
    if (!isOrdinaryCacheChild(retired, location)) continue;
    if (!isPluginCacheTaskEnded(location, tombstone)) continue;
    const observers = path.join(
      location,
      PluginBuildLockProtocol.PLUGIN_BUILD_LOCK_OBSERVERS_DIR,
    );
    let allObserversGone = true;
    try {
      if (!isOrdinaryCacheChild(location, observers)) {
        // Absence is the valid no-observer state. A present alias or a
        // nonordinary entry cannot prove that registered observers are gone.
        fs.lstatSync(observers);
        continue;
      }
      for (const observer of fs.readdirSync(observers)) {
        const observerDirectory = path.join(observers, observer);
        if (!isOrdinaryCacheChild(observers, observerDirectory)) {
          allObserversGone = false;
          break;
        }
        const holder = PluginBuildLockOwner.read(observerDirectory);
        if (
          holder === null
            ? !LockRecord.lost(observerDirectory)
            : !PluginBuildLockOwner.expired(holder, observerDirectory)
        ) {
          allObserversGone = false;
          break;
        }
      }
    } catch (error) {
      allObserversGone = (error as NodeJS.ErrnoException).code === "ENOENT";
    }
    if (!allObserversGone) continue;
    if (SourceNativeRetirement.isProtected(protocolRoot)) continue;
    try {
      fs.rmSync(location, { recursive: true, force: true });
      LockHolder.drop(protocolRoot, tombstone);
    } catch {
      // Left for the next pass.
    }
  }
}

/**
 * Remove a coordination root whose binary entry is gone and whose history is
 * empty, so that nobody can still act on one of its generations.
 *
 * The root is taken like a build takes it, moved aside whole by one rename and
 * deleted there. A build that wants the key meanwhile finds it held or finds no
 * root, and creates a new one in either case. A refused rename, such as of a
 * directory another process looks into on Windows, releases the root normally;
 * its tombstone then delays the removal to a pass of a later process. What a
 * process killed after the rename leaves has the name of an unpublished
 * candidate and ends as one (`removeLockLeftovers`).
 *
 * The file that proves this holder alive stays open until the root is aside.
 * Closed earlier, it told a build that the holder had ended, and the build took
 * the key over right before the rename moved it away (samchon/ttsc#2909).
 *
 * Two checks follow the acquisition, and neither covers the other. The first
 * sees a build that took and released the key since the look before it. The
 * second sees that the key itself was lost. While this process can be proven
 * alive, its lost generation also stands in the history, but the owner of
 * another process table is given up after a month and its history removed. A
 * process that stops right between the second check and the rename for longer
 * than its key lives still moves the build of the next owner aside, which then
 * has to build once more.
 */
function removeUnusedLockRoot(
  protocolRoot: string,
  acquireRoot: IPluginCachePruneOptions["acquireRoot"] = (lockDir, acquire) =>
    acquire(lockDir),
): void {
  const lockDir = protocolRoot.slice(0, -".v3".length);
  const entry = lockDir.slice(0, -".lock".length);
  const unused = (): boolean =>
    fs.lstatSync(entry, { throwIfNoEntry: false }) === undefined &&
    fs.readdirSync(
      path.join(
        protocolRoot,
        PluginBuildLockProtocol.PLUGIN_BUILD_LOCK_RETIRED_DIR,
      ),
    ).length === 0 &&
    SourceNativeRetirement.canRelease() &&
    !SourceNativeRetirement.isProtected(protocolRoot);
  let lease: PluginBuildLockLease | null = null;
  try {
    if (!unused()) return;
    lease = acquireRoot(lockDir, acquireForRemoval);
    if (
      lease === null ||
      !unused() ||
      // A process that was stopped here may have lost the key to a build.
      LockRecord.generation(
        path.join(
          protocolRoot,
          PluginBuildLockProtocol.PLUGIN_BUILD_LOCK_CURRENT_DIR,
        ),
      ) !== lease.generation
    )
      return;
    const { generation } = lease;
    const aside = `${protocolRoot}.candidate-${generation}`;
    // Windows moves no directory with an open file in it. There the open file
    // of a build that took the key over refuses the rename.
    if (process.platform === "win32") LockHolder.drop(protocolRoot, generation);
    // A scoped task cannot forget a root that is gone.
    SourceNativeRetirement.forget(protocolRoot, generation);
    fs.renameSync(protocolRoot, aside);
    lease = null;
    LockHolder.drop(aside, generation);
    fs.rmSync(aside, { force: true, recursive: true });
  } catch {
    // Left for a later pass.
  } finally {
    if (lease !== null)
      try {
        releasePluginBuildLock(lockDir, lease);
      } catch {
        // The generation ends with this process.
      }
  }
}

/**
 * Acquire a key to delete what it protects. One generation whose qualified
 * holder ended may be retired before one acquisition retry, and so may a lock
 * of the oldest protocol, as a build does. A deadline or missing owner never
 * authorizes GC stealing.
 */
function acquireForRemoval(lockDir: string): PluginBuildLockLease | null {
  const lease = acquirePluginBuildLock(lockDir);
  if (lease !== null) return lease;
  const observed = inspectPluginBuildLock(lockDir);
  return observed.state === "abandoned" &&
    reclaimPluginBuildLock(lockDir, observed.fence)
    ? acquirePluginBuildLock(lockDir)
    : null;
}

/** Require an ordinary immediate physical child before tombstone traversal. */
function isOrdinaryCacheChild(parent: string, child: string): boolean {
  try {
    const stats = fs.lstatSync(child);
    return (
      stats.isDirectory() &&
      !stats.isSymbolicLink() &&
      path.dirname(fs.realpathSync.native(child)) === parent
    );
  } catch {
    return false;
  }
}
