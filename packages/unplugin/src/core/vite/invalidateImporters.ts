import type { FilesystemPathIdentityContext } from "ttsc/path-identity";

import { createWatchPathIdentityContext } from "../transform/filesystem/createWatchPathIdentityContext";
import type { ViteDevServerLike } from "./ViteDevServerLike";
import type { ViteModuleNodeLike } from "./ViteModuleNodeLike";
import { selectModuleGraphs } from "./selectModuleGraphs";
import { selectModulesByFile } from "./selectModulesByFile";

/**
 * Attempt invalidation of selected module-graph nodes so a capable host can
 * retransform them on a later request. Importers keep their original spelling
 * so the module graph's exact-key lookup can hit; graph lookups still go
 * through {@link selectModulesByFile} because module-graph file keys are
 * slash-normalized and native aliases or filesystem case policy may differ from
 * the compiler's spelling byte for byte. Missing or throwing invalidation APIs
 * cannot guarantee that Vite's cached transform was discarded.
 *
 * @evidence contracts/common.md#principled-implementation
 *   Every selected graph receives the importer nodes resolved through its own
 *   lookup boundary; Vite owns invalidation and opaque node state.
 * @evidence contracts/common.md#clear-and-simple-design
 *   Nested graph/importer/node iteration expresses the complete recipient set
 *   while graph and filesystem selection remain shared helpers.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Per-node errors do not patch a graph; a reload caller can still request a
 *   full refetch. A host lacking invalidation cannot be certified as invalidated.
 * @evidence contracts/common.md#meaningful-documentation
 *   Native prose explains original spelling and lookup ownership; the nearby
 *   error comment states the fallback limit with documentation-guided separation.
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Importer spellings enter the selector's slash-normalized exact lookup and
 *   native identity fallback; original opaque nodes stay with their owning graph.
 * @evidence contracts/performance.md#efficient-algorithms
 *   E selected graph occurrences and I importer spellings perform E-times-I
 *   exact lookups; missed exact lookups lazily build one reverse identity index
 *   per graph (O(G) per graph instead of O(I * G)) sharing one call-local
 *   path-identity context. Each of N returned node occurrences invokes host
 *   invalidation independently.
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   Importers of one synchronous call share the lazily constructed path-identity
 *   context and per-graph reverse index when exact lookups miss; no state
 *   outlives the call, and host invalidation effects still run per node.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   Acquires no handle, timer or retained state beyond the synchronous call.
 */
export function invalidateImporters(
  server: ViteDevServerLike,
  importers: ReadonlySet<string>,
): void {
  let identities: FilesystemPathIdentityContext | undefined;
  const getIdentities = (): FilesystemPathIdentityContext =>
    (identities ??= createWatchPathIdentityContext());
  for (const graph of selectModuleGraphs(server)) {
    const lookup: {
      identities(): FilesystemPathIdentityContext;
      byIdentity?: Map<string, ViteModuleNodeLike[]>;
    } = { identities: getIdentities };
    for (const importer of importers) {
      for (const node of selectModulesByFile(graph, importer, lookup)) {
        try {
          graph.invalidateModule?.(node);
        } catch {
          // A graph shape this structural view mispredicts must not crash the
          // poll. As the fallback of `reloadImporters` the full reload sent
          // after this still forces a refetch. On a membership-only
          // invalidation nothing follows, so an importer whose node failed to
          // invalidate keeps Vite's cached transform until something else
          // invalidates it.
        }
      }
    }
  }
}
