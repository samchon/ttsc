import fs from "node:fs";
import path from "node:path";

import { nativeRealpath } from "../../../internal/pathIdentity/nativeRealpath";
import { CachePrunePolicy } from "./CachePrunePolicy";
import { GoBuildCacheCoordination } from "./GoBuildCacheCoordination";
import { SourceBuildCacheLayout } from "./SourceBuildCacheLayout";
import { isCacheCollectionDue } from "./isCacheCollectionDue";

/**
 * Reclaim a default-owned package artifact population after size or idle age.
 *
 * The entire base and overlay share an eviction generation. A Go-cache
 * maintenance intent excludes cooperating builders. Explicit cache roots are
 * never passed here. Metadata accounting is bounded and cannot establish a hard
 * disk ceiling while another process writes.
 *
 * Counting stops at the entry limit, and a population that large is reclaimed
 * like one over the size limit; refusing it would exempt the largest roots from
 * both limits. Removal unlinks an entry that is a link and never follows it.
 *
 * A root is counted once a day, and after each build that could add to it,
 * which asks with `force` (samchon/ttsc#2794).
 *
 * @param options.external Protect the caller's object cache from overlap.
 * @param options.force Count whenever the last count was.
 * @param options.inspect Metadata of one entry, replaceable by tests.
 * @param options.maxEntries Entries a kept population may have.
 * @param options.startHeartbeat Starts what keeps the maintenance record fresh,
 *   or returns `undefined` where nothing can.
 * @evidence contracts/common.md#principled-implementation The workspace maintenance gate precedes deletion of the sibling artifact population. A supplied external cache must also be disjoint under the same path rules as clean.
 * @evidence contracts/common.md#clear-and-simple-design One idle/size decision reclaims a complete base-and-overlay generation, leaving future builds to prepare a fresh root.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Unknown files, aliases and live leases refuse reclamation rather than being silently ignored.
 * @evidence contracts/common.md#meaningful-documentation The comment states whole-generation eviction and its concurrency and accounting limits.
 * @evidence contracts/portability.md#os-neutral-implementation Native path, directory and metadata APIs inspect ordinary entries on Windows and POSIX.
 * @evidence contracts/performance.md#efficient-algorithms A root counted within a day costs one marker read unless a build added to it. External objects add one cleanup identity check with native path and case probes. The budget walk inspects up to 100000 entries and six directory levels without reading body bytes.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work This routine decides deletion from mutable ownership and filesystem state, not reusable compilation identity.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Sixteen GiB, 100000 entries or 30 idle days triggers best-effort generation removal; active/unknown owners, locked files and errors can defer reclamation without a hard ceiling.
 */
export function prunePackageArtifactRoot(
  goBuildRoot: string,
  artifactRoot: string,
  now: number = Date.now(),
  options: {
    external?: { project: string; objects: string };
    force?: boolean;
    inspect?: (file: string) => IArtifactEntry;
    maxEntries?: number;
    startHeartbeat?: (file: string) => { stop: () => void } | undefined;
  } = {},
): void {
  let intent:
    | GoBuildCacheCoordination.GoBuildCacheCoordinationRecord
    | undefined;
  try {
    if (
      !isCacheCollectionDue(
        artifactRoot,
        CachePrunePolicy.GC_MARKER_FILE,
        now,
        CachePrunePolicy.GC_INTERVAL_MS,
        options.force,
      )
    )
      return;
    const cacheRoot =
      GoBuildCacheCoordination.canonicalGoBuildCacheRoot(goBuildRoot);
    const parent = nativeRealpath(path.dirname(artifactRoot));
    if (
      parent !== path.dirname(cacheRoot) ||
      path.basename(artifactRoot) !==
        SourceBuildCacheLayout.PACKAGE_ARTIFACTS_DIRNAME
    )
      return;
    // A link is no directory here, whatever it points at.
    if (!fs.lstatSync(artifactRoot).isDirectory()) return;
    const physical = nativeRealpath(artifactRoot);
    if (options.external) {
      const {
        resolveSafeCacheCleanupTargets,
      }: typeof import("../../../internal/resolveSafeCacheCleanupTargets") = require("../../../internal/resolveSafeCacheCleanupTargets");
      const targets = resolveSafeCacheCleanupTargets(
        options.external.project,
        [physical],
        {},
        [options.external.objects],
      );
      if (targets.length === 0) return;
    }

    intent = GoBuildCacheCoordination.createGoBuildCacheCoordinationRecord(
      cacheRoot,
      GoBuildCacheCoordination.GO_BUILD_CACHE_MAINTENANCE_DIR,
      undefined,
      options.startHeartbeat,
    );
    if (!intent.startHeartbeat()) return;
    if (
      GoBuildCacheCoordination.collectLiveGoBuildCacheCoordinationRecords(
        cacheRoot,
        GoBuildCacheCoordination.GO_BUILD_CACHE_LEASE_DIR,
        now,
      ).length !== 0
    )
      return;

    const marker = path.join(physical, ".last-used");
    const lastUsed = SourceBuildCacheLayout.readTimestamp(marker);
    const expired = lastUsed !== null && now - lastUsed > 30 * DAY_MS;
    let oversized: boolean;
    try {
      oversized = exceedsArtifactBudget(
        physical,
        options.maxEntries ?? 100000,
        options.inspect ?? fs.lstatSync,
      );
    } finally {
      // A root that is kept for an unknown entry is not counted again either.
      SourceBuildCacheLayout.replaceCacheMetadataFile(
        path.join(physical, CachePrunePolicy.GC_MARKER_FILE),
        `${now}\n`,
      );
    }
    if (expired || oversized) fs.rmSync(physical, { recursive: true });
  } catch {
    // A failed ownership observation or locked Windows body defers collection.
  } finally {
    intent?.finish();
  }
}

const DAY_MS = 24 * 60 * 60 * 1000;
const GIB = 1024 * 1024 * 1024;

/** What the count reads of one entry. */
type IArtifactEntry = Pick<fs.Stats, "isDirectory" | "isFile" | "size">;

/**
 * Whether `root` holds more than 16 GiB or `maxEntries` entries. An entry that
 * no artifact writer makes throws, which keeps the whole root.
 */
function exceedsArtifactBudget(
  root: string,
  maxEntries: number,
  inspect: (file: string) => IArtifactEntry,
): boolean {
  let entries = 0;
  let total = 0;
  const walk = (directory: string, depth: number): boolean => {
    if (depth > 6) throw new Error("artifact directory depth exceeds policy");
    for (const name of fs.readdirSync(directory)) {
      if (++entries > maxEntries) return true;
      const child = path.join(directory, name);
      const info = inspect(child);
      if (info.isDirectory()) {
        if (walk(child, depth + 1)) return true;
      } else if (info.isFile()) total += info.size;
      // A link is neither, whatever it points at.
      else throw new Error("unknown artifact entry");
    }
    return false;
  };
  return walk(root, 0) || total > 16 * GIB;
}
