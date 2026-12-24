import type { TtscSharedBuildTransformCache } from "../transform/cache/TtscSharedBuildTransformCache";
import type { TtscTransformCache } from "../transform/cache/TtscTransformCache";
import { createTransformCacheLease } from "../transform/cache/createTransformCacheLease";
import { resetTtscTransformCache } from "../transform/cache/resetTtscTransformCache";

interface ViteBuildWatchConfiguration {
  watch?: unknown;
  rollupOptions?: {
    watch?: false | { chokidar?: { usePolling?: boolean } };
  };
}

/**
 * Own Vite container identities and the build cache's session boundary.
 *
 * A replacement container may start before its predecessor ends. Only
 * registered identities decrement ownership; the last serve end resets, an
 * ordinary build releases its grace lease, and a watching build retains until
 * watcher close. Closing replaces the identity set so a late end cannot
 * decrement below zero. A serve end without an owner still resets, while a
 * build end releases only a lease this controller holds, because builds of
 * other instances hold the same one (samchon/ttsc#2568).
 *
 * Server watching is disabled only by null; build watching requires a non-null
 * value. Configuration retains the resolved object and reads its settled modes
 * again at each start, after later configResolved hooks may have mutated it.
 * Build environments share generation state. If any active build watcher polls,
 * the shared state requires polling too. Poller disposal and delivery remain
 * caller-owned.
 *
 * @evidence contracts/common.md#principled-implementation
 *   Stable container identity prevents an old end from releasing a replacement.
 *   Start refreshes modes from the retained resolution after host hooks settle;
 *   watch registration, delivery admission and polling consume those same modes.
 *   Build Chokidar options take precedence over Rollup's for each environment.
 *   The first ordinary build acquires one lease and its final end releases it;
 *   serve and watching-build resets retain their distinct actual boundaries.
 * @evidence contracts/common.md#clear-and-simple-design
 *   One mode tuple, weak owner set and count govern the existing cache lease.
 *   The end result tells the caller when its separate pollers may be disposed.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Uses the actual cache reset and lease, without a substituted backend or
 *   fabricated generation. Grace does not certify input or notification validity.
 * @evidence contracts/common.md#meaningful-documentation
 *   Prose explains overlap, unstarted and late ends, mode defaults and effect
 *   ownership without claiming installed Vite or native capture verification.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation
 *   This controller interprets host lifecycle values and object identities;
 *   native watcher/probe disposal and timer scheduling remain delegated owners.
 * @evidence contracts/performance.md#efficient-algorithms
 *   Configuration and identity membership updates avoid generation scans. Idle
 *   serve ends and watcher close delegate reset over cached promises; ordinary
 *   release delegates grace scheduling and eventual reset to the cache lease.
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   Overlapping containers share one cache, and ordinary builds share theirs with
 *   every instance of equal options; delivery and pass owners still establish
 *   whether a generation can be reused.
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   The weak set does not retain owner objects, but owners must deliver matching
 *   ends to reduce the count. Close replaces bookkeeping. The delegated lease
 *   owns its unreferenced grace timer and cache reclamation. The latest resolved
 *   configuration stays reachable through one refresh closure until replaced
 *   or the controller is collected. There is no deadline
 *   for unresolved generations or delayed timer callbacks.
 */
export function createViteBuildLifecycle(
  /** The instance's own cache, which a server or a watching build resets. */
  own: TtscTransformCache,
  /** Open what ordinary builds with equal options share; `own` if omitted. */
  openShared: () => TtscSharedBuildTransformCache = () => ({
    cache: own,
    lease: createTransformCacheLease(own),
  }),
) {
  let shared: TtscSharedBuildTransformCache | undefined;
  let held = false;
  let command: string | undefined;
  let watching = true;
  let buildWatching = false;
  let usePolling = false;
  let refreshModes = (): void => {};
  let owners = new WeakSet<object>();
  let lifecycles = 0;
  const release = (): void => {
    if (!held) return;
    held = false;
    shared?.lease.release();
  };
  return {
    /** The cache the current modes deliver from. */
    get cache(): TtscTransformCache {
      return command === "build" && !buildWatching
        ? (shared ??= openShared()).cache
        : own;
    },
    /** Current configured command; absent until the first resolution. */
    get command(): string | undefined {
      return command;
    },
    /** Serve notifications are enabled unless server.watch was exactly null. */
    get watching(): boolean {
      return watching;
    },
    /** Build phases repeat only when build.watch was non-nullish. */
    get buildWatching(): boolean {
      return buildWatching;
    },
    /** Explicit polling declared by the watchers for the resolved command. */
    get usePolling(): boolean {
      return usePolling;
    },
    /** Retain this resolution so later host hooks can settle its modes. */
    configure(config: {
      command: string;
      server?: { watch?: unknown };
      build?: ViteBuildWatchConfiguration;
      environments?: Readonly<
        Record<string, { build: ViteBuildWatchConfiguration }>
      >;
    }): void {
      refreshModes = () => {
        command = config.command;
        const watch = config.server?.watch;
        watching = watch !== null;
        if (command === "build") {
          const builds = [
            config.build,
            ...Object.values(config.environments ?? {}).map(
              ({ build }) => build,
            ),
          ];
          buildWatching = builds.some((build) => build?.watch != null);
          usePolling = builds.some((build) => {
            if (typeof build?.watch !== "object" || build.watch === null)
              return false;
            const rollup = build.rollupOptions?.watch;
            const configured =
              "chokidar" in build.watch && build.watch.chokidar;
            const chokidar = {
              ...(rollup && rollup.chokidar),
              ...(typeof configured === "object" && configured),
            };
            return chokidar.usePolling === true;
          });
        } else {
          buildWatching = false;
          usePolling =
            typeof watch === "object" &&
            watch !== null &&
            "usePolling" in watch &&
            watch.usePolling === true;
        }
      };
      refreshModes();
    },
    /** Register one container identity, acquiring only the first build lease. */
    start(owner: object): void {
      refreshModes();
      if (command !== undefined && !owners.has(owner)) {
        owners.add(owner);
        lifecycles += 1;
        if (!held && command === "build" && !buildWatching) {
          held = true;
          (shared ??= openShared()).lease.acquire();
        }
      }
    },
    /** End a known owner and return whether caller-owned pollers may close. */
    end(owner: object): boolean {
      if (owners.delete(owner)) lifecycles -= 1;
      if (lifecycles !== 0) return false;
      if (command === "serve") resetTtscTransformCache(own);
      release();
      return true;
    },
    /** Reset at watcher teardown and forget identities before any late end. */
    close(): void {
      owners = new WeakSet<object>();
      lifecycles = 0;
      resetTtscTransformCache(own);
      release();
    },
  };
}
