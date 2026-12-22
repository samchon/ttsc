import fs from "node:fs";
import path from "node:path";

import { SourceNativeRetirement } from "../../../internal/SourceNativeRetirement";
import { GoBuildCacheCoordination } from "./GoBuildCacheCoordination";
import type { IGoBuildCachePruneOptions } from "./IGoBuildCachePruneOptions";
import { SourceBuildCacheLayout } from "./SourceBuildCacheLayout";
import { isCacheCollectionDue } from "./isCacheCollectionDue";
import { removeStagingLeftovers } from "./removeStagingLeftovers";

/**
 * Attempt byte-policy eviction of selected ordinary Go cache files.
 *
 * A maintenance intent blocks new build leases. If any existing lease remains,
 * maintenance yields without object eviction; coordination metadata can still
 * change. A later invocation may retry after normal admission checks. Only
 * ordinary files immediately inside Go's two-hex buckets enter accounting;
 * nested executable-cache directories, other kinds, coordination metadata and
 * Go's trim marker are outside this byte policy. Missing observations or failed
 * removals can leave actual storage above its thresholds without a hard bound.
 *
 * A caller that just added objects asks between two daily passes with `grown`.
 * The size is then measured from the buckets that changed, and only a cache over
 * its limit is collected. A measure takes no maintenance intent, because it
 * removes nothing.
 *
 * Pending, unknown or malformed native guards skip eviction regardless of lease
 * heartbeat age. Shared-cache admission remains independent of this deletion
 * protection. Older versions do not cooperate with native guards.
 *
 * @evidence contracts/common.md#principled-implementation A published maintenance intent precedes the live-lease check, so builders and deletion coordinate over the same owned physical root before object eviction.
 * @evidence contracts/common.md#clear-and-simple-design Admission, lease exclusion, eviction and marker publication occur in order; finally invokes intent finish, whose completion/removal remain best-effort.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Go bucket spelling follows its object-cache layout; missing heartbeat startup yields instead of assuming exclusion.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain lease exclusion and which populations are outside the byte policy; inline prose explains delayed over-budget retry.
 * @evidence contracts/portability.md#os-neutral-implementation Observed ordinary-root spelling, native Dirents and per-file removals avoid shell operations and OS-default identity assumptions; sequential metadata checks do not pin later pathnames.
 * @evidence contracts/performance.md#efficient-algorithms A root whose marker is recent costs one marker read. One that grew since adds one listing, one stat for each of at most 256 buckets, and the files of the buckets that changed. Otherwise listing includes root/bucket entries and their names; selected-file native stats and two O(N log N) numeric sorts account for N observed files without reading payload bytes. Arrays/Sets retain path text and metadata. Root validation, marker bytes, lease-record scans and heartbeat startup add delegated native/JSON costs; inaccessible observations can undercount rather than certify total disk usage.
 *
 * @evidence contracts/performance.md#reuse-equivalent-work The measured bytes of a bucket stand while its directory keeps its date and no pass came between, and are recorded only while no build may be writing. Go itself establishes the equivalence of objects.
 *
 * @evidence contracts/performance.md#bound-retention-and-release-resources Default 8 GiB triggers removal toward 6 GiB of accounted files, with a target-sized metadata-recent reserve. Live/unknown leases, missing observations, excluded kinds and failed deletion prevent a hard disk bound. Finally calls intent finish; ordinary synchronous callers do not join refresher termination, while opted-in owners join tracked exit/close and receive failures. Native guards can retain inputs without an age bound; record cleanup can fail; marker pacing requires another invocation and does not schedule maintenance itself.
 */
export function pruneGoBuildCacheRoot(
  root: string,
  options: IGoBuildCachePruneOptions = {},
): void {
  let intent:
    | GoBuildCacheCoordination.GoBuildCacheCoordinationRecord
    | undefined;
  try {
    const now = options.now ?? Date.now();
    const maxBytes = options.maxBytes ?? GO_BUILD_CACHE_MAX_BYTES;
    const due = isCacheCollectionDue(
      root,
      GO_BUILD_CACHE_GC_MARKER_FILE,
      now,
      GO_BUILD_CACHE_GC_INTERVAL_MS,
      options.force,
    );
    if (!due && options.grown !== true) return;
    options.onWork?.("resolve");
    const cacheRoot = GoBuildCacheCoordination.canonicalGoBuildCacheRoot(root);
    if (SourceNativeRetirement.isProtected(cacheRoot)) return;
    if (!due && measureGoBuildCache(cacheRoot, now, options.onWork) <= maxBytes)
      return;
    const marker = path.join(cacheRoot, GO_BUILD_CACHE_GC_MARKER_FILE);

    intent = GoBuildCacheCoordination.createGoBuildCacheCoordinationRecord(
      cacheRoot,
      GoBuildCacheCoordination.GO_BUILD_CACHE_MAINTENANCE_DIR,
      undefined,
      options.startHeartbeat,
    );
    if (!intent.startHeartbeat()) {
      // Maintenance is opportunistic. Without an independent heartbeat a
      // synchronous scan could look abandoned while it is still deleting, so
      // yield instead of weakening the build/maintenance exclusion.
      return;
    }
    if (
      GoBuildCacheCoordination.collectLiveGoBuildCacheCoordinationRecords(
        cacheRoot,
        GoBuildCacheCoordination.GO_BUILD_CACHE_LEASE_DIR,
        now,
      ).length !== 0
    ) {
      return;
    }

    // A build that uses this cache as its own GOCACHE publishes no lease, only a
    // guard, and may have started since the look above.
    if (SourceNativeRetirement.isProtected(cacheRoot)) return;
    removeStagingLeftovers(cacheRoot);
    options.onWork?.("snapshot");
    const remainingBytes = pruneGoBuildCacheEntries(cacheRoot, {
      maxBytes,
      now,
      protectedAgeMs: options.protectedAgeMs ?? GO_BUILD_CACHE_PROTECTED_AGE_MS,
      remove: options.remove ?? ((file) => fs.rmSync(file, { force: true })),
      targetBytes: options.targetBytes ?? GO_BUILD_CACHE_TARGET_BYTES,
    });
    // If recent protection or a transient delete failure left the cache above
    // the ceiling, retry after the protection window instead of suppressing
    // every maintenance attempt for a full day.
    const protectedAgeMs =
      options.protectedAgeMs ?? GO_BUILD_CACHE_PROTECTED_AGE_MS;
    const markerTimestamp =
      remainingBytes > maxBytes
        ? now - GO_BUILD_CACHE_GC_INTERVAL_MS + protectedAgeMs
        : now;
    SourceBuildCacheLayout.replaceCacheMetadataFile(
      marker,
      `${markerTimestamp}\n`,
    );
    // The next measure starts anew, so no wrong one outlives a day.
    fs.rmSync(path.join(cacheRoot, GO_BUILD_CACHE_SIZE_FILE), { force: true });
  } catch {
    // Go-cache GC is opportunistic; builds still proceed when it fails.
  } finally {
    intent?.finish();
  }
}

// Go's own object-cache trim is age-based and has no size ceiling. The default
// ttsc-owned cache therefore triggers collection above 8 GiB and trims toward
// 6 GiB of selected ordinary files. A target-sized newest cohort eligible by
// observed mtime (including the declared one-hour access granularity allowance)
// is reserved; this is not proof of actual recent use or a hard storage ceiling.
const GO_BUILD_CACHE_GC_INTERVAL_MS = 24 * 60 * 60 * 1000;

const GO_BUILD_CACHE_MAX_BYTES = 8 * 1024 * 1024 * 1024;

const GO_BUILD_CACHE_TARGET_BYTES = 6 * 1024 * 1024 * 1024;

const GO_BUILD_CACHE_PROTECTED_AGE_MS = 60 * 60 * 1000;

const GO_BUILD_CACHE_GC_MARKER_FILE = ".ttsc-gc";

// Go amortizes cache-hit mtime writes over one hour. An object used inside
// ttsc's one-hour protection window may therefore still carry an mtime almost
// one additional hour old.
const GO_BUILD_CACHE_ACCESS_MTIME_GRANULARITY_MS = 60 * 60 * 1000;

/** Snapshot metadata for one ordinary Go object selected by this pass. */
interface GoBuildCacheObject {
  /** Physical object path beneath the selected cache root. */
  file: string;

  /** Native last-use modification timestamp, in milliseconds. */
  lastUsedAt: number;

  /** Snapshot byte size used for eviction accounting. */
  size: number;
}

/** Prune oldest objects toward the byte target while reserving a recent cohort. */
function pruneGoBuildCacheEntries(
  root: string,
  options: {
    maxBytes: number;
    now: number;
    protectedAgeMs: number;
    remove: (file: string) => void;
    targetBytes: number;
  },
): number {
  const entries = collectGoBuildCacheObjects(root);
  let total = entries.reduce((sum, entry) => sum + entry.size, 0);
  if (total <= options.maxBytes) {
    return total;
  }
  // Protect the newest recent objects only up to one target-sized cohort
  // reserve. Protecting every object younger than an hour would let repeated
  // 2.9 GiB cold builds grow without bound during that hour.
  const protectedFiles = new Set<string>();
  let protectedBytes = 0;
  for (const entry of [...entries].sort(
    (a, b) => b.lastUsedAt - a.lastUsedAt,
  )) {
    if (
      options.now - entry.lastUsedAt >
      options.protectedAgeMs + GO_BUILD_CACHE_ACCESS_MTIME_GRANULARITY_MS
    ) {
      continue;
    }
    if (protectedBytes >= options.targetBytes) {
      break;
    }
    if (protectedBytes + entry.size > options.targetBytes) {
      break;
    }
    protectedFiles.add(entry.file);
    protectedBytes += entry.size;
  }
  for (const entry of entries.sort((a, b) => a.lastUsedAt - b.lastUsedAt)) {
    if (total <= options.targetBytes) {
      return total;
    }
    if (protectedFiles.has(entry.file)) {
      continue;
    }
    try {
      options.remove(entry.file);
      total -= entry.size;
    } catch {
      // A concurrent antivirus/indexer can transiently hold a file on Windows.
    }
  }
  return total;
}

/**
 * The bytes of all objects, read again only in the buckets that changed.
 *
 * Go adds an object by creating a file in its bucket, and that dates the
 * directory. The bytes of a bucket whose date still stands are those of the last
 * measure (samchon/ttsc#2794). Go writes an object in place, so nothing is
 * remembered while another build may be writing one. A bucket changed within the
 * last seconds is not remembered either: a coarse file system gives the next
 * object the same date.
 *
 * A record holds only beside the marker it was made under, so every bucket is
 * read again after a pass, also one of another ttsc version. Until then an
 * object that a killed Go left short, and a later one completed, counts as
 * short.
 */
function measureGoBuildCache(
  root: string,
  now: number,
  onWork: IGoBuildCachePruneOptions["onWork"],
): number {
  const record = path.join(root, GO_BUILD_CACHE_SIZE_FILE);
  const marker = fs.readFileSync(
    path.join(root, GO_BUILD_CACHE_GC_MARKER_FILE),
    "utf8",
  );
  const known = readGoBuildCacheSizes(record, marker);
  const sizes = new Map<string, readonly [mtimeMs: number, bytes: number]>();
  const idle = (): boolean =>
    !SourceNativeRetirement.isProtected(root) &&
    GoBuildCacheCoordination.collectLiveGoBuildCacheCoordinationRecords(
      root,
      GoBuildCacheCoordination.GO_BUILD_CACHE_LEASE_DIR,
      now,
    ).length === 0;
  // Whether no build was writing before the first bucket was read.
  let idleBefore: boolean | undefined;
  let total = 0;
  for (const name of goBuildCacheBuckets(root)) {
    const bucket = path.join(root, name);
    // Dated before it is read: what comes later dates it again.
    const stats = fs.statSync(bucket, { throwIfNoEntry: false });
    if (stats === undefined) continue;
    const last = known.get(name);
    let size = last;
    if (last?.[0] !== stats.mtimeMs) {
      idleBefore ??= idle();
      onWork?.("measure");
      size = [
        stats.mtimeMs,
        goBuildCacheBucketObjects(bucket).reduce(
          (sum, object) => sum + object.size,
          0,
        ),
      ];
    }
    if (stats.mtimeMs < now - GO_BUILD_CACHE_DATE_GRANULARITY_MS)
      sizes.set(name, size!);
    total += size![1];
  }
  if (idleBefore === true && idle())
    try {
      SourceBuildCacheLayout.replaceCacheMetadataFile(
        record,
        JSON.stringify({ marker, buckets: [...sizes] }),
      );
    } catch {
      // The next build measures the same buckets once more.
    }
  return total;
}

/** File of {@link measureGoBuildCache} beside the interval marker. */
const GO_BUILD_CACHE_SIZE_FILE = ".ttsc-gc-size";

/** The coarsest dates a supported file system keeps, those of FAT. */
const GO_BUILD_CACHE_DATE_GRANULARITY_MS = 2_000;

/**
 * What the last measure under `marker` found, or nothing when its record cannot
 * be read.
 */
function readGoBuildCacheSizes(
  file: string,
  marker: string,
): Map<string, readonly [mtimeMs: number, bytes: number]> {
  try {
    const record = JSON.parse(fs.readFileSync(file, "utf8")) as {
      buckets?: unknown;
      marker?: unknown;
    };
    const entries = record.buckets;
    if (
      record.marker === marker &&
      Array.isArray(entries) &&
      entries.every(
        (entry) =>
          Array.isArray(entry) &&
          Array.isArray(entry[1]) &&
          Number.isSafeInteger(entry[1][1]) &&
          entry[1][1] >= 0,
      )
    )
      return new Map(entries);
  } catch {
    // Absent or damaged.
  }
  return new Map();
}

/** Snapshot ordinary files in Go's two-hex object buckets. */
function collectGoBuildCacheObjects(root: string): GoBuildCacheObject[] {
  return goBuildCacheBuckets(root).flatMap((name) =>
    goBuildCacheBucketObjects(path.join(root, name)),
  );
}

/** Names of Go's two-hex object buckets. */
function goBuildCacheBuckets(root: string): string[] {
  try {
    return fs
      .readdirSync(root, { withFileTypes: true })
      .filter(
        (entry) => entry.isDirectory() && /^[0-9a-f]{2}$/.test(entry.name),
      )
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

/** Snapshot ordinary files directly inside one bucket. */
function goBuildCacheBucketObjects(directory: string): GoBuildCacheObject[] {
  const output: GoBuildCacheObject[] = [];
  let files: fs.Dirent[];
  try {
    files = fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    return output;
  }
  for (const file of files) {
    if (!file.isFile()) {
      continue;
    }
    const absolute = path.join(directory, file.name);
    try {
      const stats = fs.statSync(absolute);
      output.push({
        file: absolute,
        lastUsedAt: stats.mtimeMs,
        size: stats.size,
      });
    } catch {}
  }
  return output;
}
