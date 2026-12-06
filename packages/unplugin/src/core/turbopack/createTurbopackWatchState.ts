import path from "node:path";

import type { HostWatchBridge } from "../bridge/HostWatchBridge";
import { openHostWatchBridge } from "../bridge/openHostWatchBridge";
import { refreshProjectRecordFiles } from "../bridge/refreshProjectRecordFiles";

/**
 * Own per-root watch bridges and per-tool-directory record refresh state for
 * Turbopack loader workers.
 *
 * A Turbopack worker can serve modules across multiple `rootContext` values in
 * a monorepo or multi-app workspace, and receives no build-start hook. Keying
 * bridges by resolved `projectRoot` and refreshes by resolved `toolDirectory`
 * ensures each root owns its own anchored observer and refreshes its persisted
 * project records independently. Recording the refreshed compiler-arguments
 * identity only after `refreshProjectRecordFiles` succeeds ensures a failed
 * refresh is retried rather than permanently suppressed.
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
 *   Native paragraphs explain multi-root worker isolation and post-success
 *   refresh recording, with tags separated per documentation guidance.
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Node `path.resolve` normalizes lexical map keys while delegated bridge and
 *   record refresh operations own native filesystem and watcher behavior.
 * @evidence contracts/performance.md#efficient-algorithms
 *   Keyed Map lookups avoid scanning other roots; record inventory runs only on
 *   the first delivery per root/tool directory or after compiler arguments
 *   change, and each watching delivery advances its root bridge once.
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   Deliveries sharing one resolved `projectRoot` reuse its live bridge and
 *   completed record refresh under matching compiler arguments without sharing
 *   across distinct roots or failed refreshes.
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   Retains one bridge per observed watching `projectRoot` and one argument
 *   digest per refreshed one-shot `toolDirectory` for the Turbopack worker's
 *   lifetime, matching Turbopack's lack of a loader teardown hook.
 */
export function createTurbopackWatchState(
  operations: {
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
    operations.openBridge ?? ((root: string) => openHostWatchBridge(root));
  const refreshRecords =
    operations.refreshRecords ??
    ((
      toolDirectory: string,
      bridge: HostWatchBridge | undefined,
      compilerArguments: string,
    ) =>
      refreshProjectRecordFiles(
        toolDirectory,
        bridge,
        undefined,
        compilerArguments,
      ));
  const bridges = new Map<
    string,
    {
      bridge: HostWatchBridge;
      refreshedToolDirectories: Map<string, string>;
    }
  >();
  const refreshed = new Map<string, string>();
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
      if (watching && canWatch) {
        let entry = bridges.get(resolvedRoot);
        if (entry === undefined) {
          entry = {
            bridge: openBridge(resolvedRoot),
            refreshedToolDirectories: new Map(),
          };
          bridges.set(resolvedRoot, entry);
        }
        if (
          entry.refreshedToolDirectories.get(resolvedToolDirectory) !==
          compilerArguments
        ) {
          entry.refreshedToolDirectories.delete(resolvedToolDirectory);
          refreshRecords(
            resolvedToolDirectory,
            entry.bridge,
            compilerArguments,
          );
          entry.refreshedToolDirectories.set(
            resolvedToolDirectory,
            compilerArguments,
          );
        }
        return {
          bridge: entry.bridge,
          startedAt: entry.bridge.begin(),
        };
      }
      if (refreshed.get(resolvedToolDirectory) !== compilerArguments) {
        refreshed.delete(resolvedToolDirectory);
        refreshRecords(resolvedToolDirectory, undefined, compilerArguments);
        refreshed.set(resolvedToolDirectory, compilerArguments);
      }
      return { bridge: undefined, startedAt: undefined };
    },
  };
}
