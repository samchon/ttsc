import fs from "node:fs";
import path from "node:path";

import { SourceNativeRetirement } from "../../../internal/SourceNativeRetirement";
import { nativeRealpath } from "../../../internal/pathIdentity/nativeRealpath";
import { removeLockLeftovers } from "../../../internal/removeLockLeftovers";
import { DirectoryLock } from "../../../system/lock/DirectoryLock";
import { ProcessIdentity } from "../../../system/process/ProcessIdentity";
import { CachePrunePolicy } from "./CachePrunePolicy";
import type { IPluginCachePruneOptions } from "./IPluginCachePruneOptions";
import { PluginBinaryUse } from "./PluginBinaryUse";
import { SourceBuildCacheLayout } from "./SourceBuildCacheLayout";
import { isCacheCollectionDue } from "./isCacheCollectionDue";
import { pluginBuildLock } from "./pluginBuildLock";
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
 * An entry is deleted under the lock that a builder takes (`pluginBuildLock`). A
 * former holder that lost the lock while it still ran keeps its entry until it
 * is done or its process ended. Returned binaries have independent reservations
 * of their readers. Deletion inspects them under the lock and preserves live or
 * unknown consumers, including after a producer has completed and released its
 * build.
 *
 * The lock itself goes after its entry, once nobody can act on it any more
 * (`DirectoryLock.remove`), so a superseded key leaves nothing behind.
 *
 * Versions before 0.31 locked a key in `<entry>.lock` or `<entry>.lock.v2`.
 * Their version is part of the key, so no build of this version uses their
 * entries. These directories are removed by age alone (samchon/ttsc#3986).
 *
 * Owners of another process table, such as a removed container, cannot be
 * probed. Their records stop protecting payloads and history after a month
 * (`LockRecord.expired`). Work that a killed process never published goes at
 * the same age (`removeLockLeftovers`, `removeStagingLeftovers`).
 *
 * @evidence contracts/common.md#principled-implementation A binary is deleted only under the lock of its key and only when the history of that lock names nobody who could still write to the entry.
 * @evidence contracts/common.md#clear-and-simple-design Entries are measured and evicted first, and their locks collected afterwards by the operations of the lock, because the two end at different times.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Unknown ownership of a lock this version uses defers reclamation instead of hiding uncertainty under a timeout; only forms no build of this version uses go by age.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs distinguish target-sized recent protection, retry behavior and the end of a lock.
 * @evidence contracts/portability.md#os-neutral-implementation Root and history-child lstat/realpath checks and payload Dirent selection use observed native kinds and spelling; these sequential observations do not pin pathnames against replacement. Native deletion failures defer eviction without assuming volume case policy.
 * @evidence contracts/performance.md#efficient-algorithms A root whose marker is recent costs one marker read, and after a build the size of one entry and one small record. Otherwise the age and size phases share one recursive payload metadata snapshot; two entry sorts add O(E log E) comparisons. Each key adds one look at its lock and its history, and each eviction the records of its readers and the deleted files. Binary bytes are not read, but inaccessible size observations can undercount. Delegated lock inspection/retirement can retry without a deadline.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Producers and build locks establish valid binary reuse; this operation selects reclamation candidates.
 *
 * @evidence contracts/performance.md#bound-retention-and-release-resources Each deletion attempt owns one lease with finally release; cleanup failure may retain ownership, and eligible native retries can block indefinitely. Removal of payload/history is attempted, not guaranteed: live/unknown readers, protected entries and failures can retain bytes without a finite bound, while an unused lock ends with a later pass and a lock of an older form after a month. Backdated markers only enable a later invocation.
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
    options.onWork?.("locks");
    pruneLockRoots(cacheRoot);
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
    // The line appended above ends the file.
    const lines = fs.readFileSync(file, "utf8").split("\n").slice(0, -1);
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
    const physical = nativeRealpath(path.resolve(entry));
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

/**
 * Read usage metadata, falling back to binary or directory timestamps.
 *
 * An entry whose directory cannot be looked up counts as used now, so this pass
 * leaves it alone and goes on with the others. Windows refuses the lookup while
 * another process deletes the directory (samchon/ttsc#3983).
 */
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

/**
 * Remove one binary entry under its lock.
 *
 * A former holder that lost the lock while it still ran may publish or delete
 * until it ends. As long as the history of the lock names one, the entry stays,
 * although the lock itself is free.
 */
function removeCacheEntry(entry: PluginCacheEntry): boolean {
  const lock = pluginBuildLock(entry.dir);
  let lease: DirectoryLock.Lease | undefined;
  try {
    lease = lock.take();
    if (
      lease === undefined ||
      !keepsHistory(lock) ||
      lock.collect() !== "empty" ||
      PluginBinaryUse.hasLiveOwners(entry.dir)
    ) {
      return false;
    }
    fs.rmSync(entry.dir, { recursive: true, force: true });
    return !fs.existsSync(entry.dir);
  } catch {
    // Failed acquisition or native sharing errors defer optional eviction.
    return false;
  } finally {
    if (lease !== undefined) {
      try {
        pluginBuildLock.release(lock, lease);
      } catch {
        // The generation ends with this process.
      }
    }
  }
}

/**
 * Collect the locks beside the entries. A lock whose entry is gone goes
 * completely, unless somebody can still act on it. Any other one loses only
 * what ended processes left in it.
 *
 * A directory of an older form goes once it is a month old, whatever it holds
 * (`ProcessIdentity.outlived`).
 */
function pruneLockRoots(root: string): void {
  removeLockLeftovers(root);
  let names: string[];
  try {
    names = fs.readdirSync(root);
  } catch {
    return;
  }
  for (const name of names) {
    const form = /\.lock(?:\.v[23])?$/.exec(name)?.[0];
    if (form === undefined) continue;
    const directory = path.join(root, name);
    if (!isOrdinaryCacheChild(root, directory)) continue;
    try {
      if (form !== pluginBuildLock.SUFFIX) {
        if (ProcessIdentity.outlived(directory))
          fs.rmSync(directory, { force: true, recursive: true });
        continue;
      }
      const entry = directory.slice(0, -form.length);
      const lock = pluginBuildLock(entry);
      const unused = (): boolean =>
        fs.lstatSync(entry, { throwIfNoEntry: false }) === undefined &&
        keepsHistory(lock) &&
        SourceNativeRetirement.canRelease();
      if (unused()) lock.remove(unused);
      else lock.collect();
    } catch {
      // Left for the next pass.
    }
  }
}

/**
 * Whether the history of a lock is an ordinary directory. A lost or replaced
 * one proves nothing about former holders.
 */
function keepsHistory(lock: DirectoryLock): boolean {
  return isOrdinaryCacheChild(
    lock.directory,
    path.join(lock.directory, DirectoryLock.RETIRED),
  );
}

/** Require an ordinary immediate physical child before looking into it. */
function isOrdinaryCacheChild(parent: string, child: string): boolean {
  try {
    const stats = fs.lstatSync(child);
    return (
      stats.isDirectory() &&
      !stats.isSymbolicLink() &&
      path.dirname(nativeRealpath(child)) === parent
    );
  } catch {
    return false;
  }
}
