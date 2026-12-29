import path from "node:path";
import { createCaseSensitivityObservations } from "ttsc/path-identity";

import type { HostWatchBridge } from "../bridge/HostWatchBridge";
import { openHostWatchBridge } from "../bridge/openHostWatchBridge";
import { refreshProjectRecordFiles } from "../bridge/refreshProjectRecordFiles";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscTransformFilesystemOperations } from "../transform/filesystem/TtscTransformFilesystemOperations";
import { createHostPathIdentityContext } from "../transform/filesystem/createHostPathIdentityContext";
import { pathIdentityKey } from "../transform/filesystem/pathIdentityKey";
import { BoundedMap } from "../transform/utils/BoundedMap";

const MAX_CACHED_IDENTITY_PATHS = 64;

/**
 * Own per-root watch bridges and per-tool-directory record refresh state for
 * Turbopack loader workers.
 *
 * A Turbopack worker can serve modules across multiple `rootContext` values in
 * a monorepo or multi-app workspace, and receives no build-start hook. Keying
 * bridges by physical path identity (`pathIdentityKey`) of `projectRoot` and
 * refreshes by physical path identity of `toolDirectory` ensures each root owns
 * its own anchored observer and refreshes its persisted project records
 * independently while deduplicating symlinked or case-equivalent spellings of
 * the same root. Recording the refreshed compiler-arguments identity only after
 * `refreshProjectRecordFiles` succeeds ensures a failed refresh is retried
 * rather than permanently suppressed.
 *
 * A one-shot worker cannot tell Turbopack to forget a module, and does not know
 * whether Turbopack restores any. If a stale record cannot be moved, it warns
 * and goes on (samchon/ttsc#3631). A watching worker's bridge warns of such a
 * record itself.
 *
 * @evidence contracts/common.md#principled-implementation
 *   Watching roots each own a bridge anchored at their resolved `projectRoot`
 *   and refresh their `toolDirectory` records whenever the effective compiler
 *   arguments change; one-shot builds track refreshes per `toolDirectory` and
 *   mark completion only after refresh succeeds.
 * @evidence contracts/common.md#clear-and-simple-design
 *   One focused state object owns bridge lookup and refresh gating while
 *   `openHostWatchBridge` and `refreshProjectRecordFiles` keep observer and
 *   persisted-record responsibilities.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Uses supplied bridge/refresh seams directly without fabricating refresh
 *   success or merging unrelated workspace roots onto one bridge.
 * @evidence contracts/common.md#meaningful-documentation
 *   Native paragraphs explain multi-root worker isolation, physical-identity
 *   deduplication and post-success refresh recording, with tags separated per
 *   documentation guidance.
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Derives map keys with `pathIdentityKey` over a fresh
 *   `createHostPathIdentityContext()` so symlinks and per-directory case
 *   policies deduplicate without OS-wide case guesses, while passing resolved
 *   lexical spellings to delegated bridge and record refresh operations.
 * @evidence contracts/performance.md#efficient-algorithms
 *   Keyed Map lookups avoid scanning other roots; each delivery resolves live
 *   physical paths so symlink retargets are observed immediately, while a
 *   bounded per-worker directory case-sensitivity memo avoids repeated
 *   per-directory case probes on unchanged physical ancestors.
 *   Record inventory runs only on the first delivery per root/tool directory or
 *   after compiler arguments change, and each watching delivery advances its
 *   root bridge once.
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   Deliveries resolving to the same current physical `projectRoot` and
 *   `toolDirectory` reuse the root's live bridge, per-directory case policy and
 *   completed record refresh under matching compiler arguments without sharing
 *   across retargeted symlinks, distinct roots or failed refreshes.
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   Retains one bridge per observed watching physical `projectRoot`, one
 *   argument digest per refreshed one-shot physical `toolDirectory` and at most
 *   64 cached directory case-sensitivity entries for the Turbopack worker's
 *   lifetime, matching Turbopack's lack of a loader teardown hook.
 */
export function createTurbopackWatchState(
  operations: {
    filesystem?: TtscTransformFilesystemOperations;
    openBridge?: (projectRoot: string) => HostWatchBridge;
    refreshRecords?: (
      toolDirectory: string,
      bridge: HostWatchBridge | undefined,
      compilerArguments: string,
    ) => void;
  } = {},
): {
  /** Prepare watching bridge or one-shot record refresh for one delivery. */
  prepare(props: {
    projectRoot: string;
    toolDirectory: string;
    compilerArguments: string;
    watching: boolean;
    canWatch: boolean;
  }): { bridge: HostWatchBridge | undefined; startedAt: number | undefined };
} {
  const openBridge =
    operations.openBridge ??
    // Turbopack reports no end of a build, and spreads one project's modules
    // over its loader workers.
    ((root: string) =>
      openHostWatchBridge(root, {}, undefined, undefined, {
        modules: true,
        pooled: true,
      }));
  const refreshRecords =
    operations.refreshRecords ??
    ((
      toolDirectory: string,
      bridge: HostWatchBridge | undefined,
      compilerArguments: string,
    ) => {
      try {
        refreshProjectRecordFiles(
          toolDirectory,
          bridge,
          undefined,
          compilerArguments,
          false,
          bridge === undefined,
        );
      } catch (error) {
        if (bridge !== undefined) throw error;
        const reason = error instanceof Error ? error.message : String(error);
        process.emitWarning(
          `${reason}. It cannot tell Turbopack that modules in its cache may ` +
            `be out of date. Make ${toolDirectory} writable, or remove it.`,
          { code: "TTSC_PROJECT_RECORD_UNWRITABLE" },
        );
      }
    });
  const bridges = new Map<
    string,
    {
      bridge: HostWatchBridge;
      refreshedToolDirectories: Map<string, string>;
    }
  >();
  const refreshed = new Map<string, string>();
  const filesystem = operations.filesystem ?? DEFAULT_FILESYSTEM_OPERATIONS;
  const caseSensitiveCache = new Map<string, boolean | undefined>();
  const observeCaseSensitive = (directory: string): boolean | undefined => {
    if (caseSensitiveCache.has(directory))
      return BoundedMap.touch(caseSensitiveCache, directory);
    const answer =
      filesystem.caseSensitive !== undefined
        ? filesystem.caseSensitive(directory)
        : createCaseSensitivityObservations({
            lstat: filesystem.lstat,
            platform: filesystem.platform,
            readdir: (location) =>
              filesystem.readdir(location).map((entry) => entry.name),
            realpath: filesystem.realpath,
          })(directory);
    BoundedMap.set(
      caseSensitiveCache,
      directory,
      answer,
      MAX_CACHED_IDENTITY_PATHS,
    );
    return answer;
  };
  const resolveIdentityKeys = (
    resolvedRoot: string,
    resolvedToolDirectory: string,
  ): { rootKey: string; toolKey: string } => {
    const identities = createHostPathIdentityContext(
      filesystem,
      observeCaseSensitive,
    );
    return {
      rootKey: pathIdentityKey(resolvedRoot, identities),
      toolKey: pathIdentityKey(resolvedToolDirectory, identities),
    };
  };
  return {
    prepare({
      projectRoot,
      toolDirectory,
      compilerArguments,
      watching,
      canWatch,
    }) {
      const resolvedRoot = path.resolve(projectRoot);
      const resolvedToolDirectory = path.resolve(toolDirectory);
      const { rootKey, toolKey } = resolveIdentityKeys(
        resolvedRoot,
        resolvedToolDirectory,
      );
      if (watching && canWatch) {
        let entry = bridges.get(rootKey);
        if (entry === undefined) {
          entry = {
            bridge: openBridge(resolvedRoot),
            refreshedToolDirectories: new Map(),
          };
          bridges.set(rootKey, entry);
        }
        if (entry.refreshedToolDirectories.get(toolKey) !== compilerArguments) {
          entry.refreshedToolDirectories.delete(toolKey);
          refreshRecords(
            resolvedToolDirectory,
            entry.bridge,
            compilerArguments,
          );
          entry.refreshedToolDirectories.set(toolKey, compilerArguments);
        }
        return {
          bridge: entry.bridge,
          startedAt: entry.bridge.begin(),
        };
      }
      if (refreshed.get(toolKey) !== compilerArguments) {
        refreshed.delete(toolKey);
        refreshRecords(resolvedToolDirectory, undefined, compilerArguments);
        refreshed.set(toolKey, compilerArguments);
      }
      return { bridge: undefined, startedAt: undefined };
    },
  };
}
