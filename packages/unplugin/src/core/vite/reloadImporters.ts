import type { FilesystemPathIdentityContext } from "ttsc/path-identity";

import { createWatchPathIdentityContext } from "../transform/filesystem/createWatchPathIdentityContext";
import type { ViteDevServerLike } from "./ViteDevServerLike";
import type { ViteModuleGraphLike } from "./ViteModuleGraphLike";
import type { ViteModuleNodeLike } from "./ViteModuleNodeLike";
import { invalidateImporters } from "./invalidateImporters";
import { selectModulesByFile } from "./selectModulesByFile";
import { sendFullReload } from "./sendFullReload";

/**
 * Request propagation of selected importer nodes through Vite's reload API
 * (samchon/ttsc#1393); Vite owns acceptance and client effects.
 *
 * A compiler-only input, such as an interface a typia validator is generated
 * from, used to reload the whole page, so every client lost its state even
 * where the importer sat inside an HMR boundary. Each environment's
 * `reloadModule` (Vite 6+), or the server's (Vite 5), now receives the
 * importer's nodes. Vite then decides acceptance boundaries, SSR handling, and
 * whether a full reload is due. A host without that API, a server with `hmr:
 * false`, or a reload that fails, falls back to invalidating the importers and
 * requesting a full reload.
 *
 * @evidence contracts/common.md#principled-implementation
 *   Nodes are passed to their owning environment/server reload operation so
 *   Vite decides HMR acceptance. Disabled HMR, absent APIs and rejected promises
 *   retain the supported invalidate-plus-full-reload behavior.
 * @evidence contracts/common.md#clear-and-simple-design
 *   Recipient discovery precedes scheduling, and one fallback owns the degraded
 *   path rather than duplicating transport policy at each missing capability.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Fallback handles an actual unsupported host capability or reload failure;
 *   it does not fabricate HMR success or mutate foreign acceptance internals.
 * @evidence contracts/common.md#meaningful-documentation
 *   Native paragraphs explain importer propagation, preserved client state and
 *   fallback conditions, with separate tags following documentation guidance.
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Importer filesystem spellings enter selectModulesByFile's normalized exact
 *   lookup and native identity fallback; environment nodes remain opaque and
 *   are delivered to their owning host, without replacing their file spelling.
 * @evidence contracts/performance.md#efficient-algorithms
 *   E environment targets and I importers perform E-times-I exact lookups;
 *   missed exact lookups lazily build one reverse identity index per graph
 *   (O(G) per graph instead of O(I * G)) sharing one call-local path-identity
 *   context. N selected node occurrences allocate N promises; failure adds the
 *   delegated invalidation pass and channel fanout.
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   Importers of one synchronous call share the lazily constructed path-identity
 *   context and per-graph reverse index when exact lookups miss; no lookup state
 *   outlives the call, and host reload effects still run per node.
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   The selected targets and N queued reload tasks have no concurrency/count
 *   cap or cancellation here. Pending promise reactions retain host/node or
 *   fallback references until settlement; early rejection cannot cancel the
 *   other host reloads. No native watch handle is acquired by this routing step.
 */
export function reloadImporters(
  server: ViteDevServerLike,
  importers: ReadonlySet<string>,
): void {
  const fallback = (): void => {
    invalidateImporters(server, importers);
    sendFullReload(server);
  };
  if (server.config?.server?.hmr === false) {
    fallback();
    return;
  }
  const targets: {
    graph: ViteModuleGraphLike;
    reload: (node: ViteModuleNodeLike) => Promise<void>;
  }[] = [];
  const environments = Object.values(server.environments ?? {});
  for (const environment of environments) {
    if (environment?.moduleGraph === undefined) continue;
    if (typeof environment.reloadModule !== "function") {
      fallback();
      return;
    }
    targets.push({
      graph: environment.moduleGraph,
      reload: (node) => environment.reloadModule!(node),
    });
  }
  if (targets.length === 0) {
    if (
      server.moduleGraph === undefined ||
      typeof server.reloadModule !== "function"
    ) {
      fallback();
      return;
    }
    targets.push({
      graph: server.moduleGraph,
      reload: (node) => server.reloadModule!(node),
    });
  }
  const reloads: Promise<void>[] = [];
  let identities: FilesystemPathIdentityContext | undefined;
  const getIdentities = (): FilesystemPathIdentityContext =>
    (identities ??= createWatchPathIdentityContext());
  for (const { graph, reload } of targets) {
    const lookup: {
      identities(): FilesystemPathIdentityContext;
      byIdentity?: Map<string, ViteModuleNodeLike[]>;
    } = { identities: getIdentities };
    for (const importer of importers) {
      for (const node of selectModulesByFile(graph, importer, lookup)) {
        reloads.push(Promise.resolve().then(() => reload(node)));
      }
    }
  }
  Promise.all(reloads).catch(fallback);
}
