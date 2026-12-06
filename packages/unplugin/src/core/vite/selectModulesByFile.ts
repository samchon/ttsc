import type { FilesystemPathIdentityContext } from "ttsc/path-identity";

import { createHostPathIdentityContext } from "../transform/filesystem/createHostPathIdentityContext";
import { pathIdentityKey } from "../transform/filesystem/pathIdentityKey";
import type { ViteModuleGraphLike } from "./ViteModuleGraphLike";
import type { ViteModuleNodeLike } from "./ViteModuleNodeLike";

/**
 * Look up the module nodes registered for one importer spelling: the fast
 * slash-normalized `getModulesByFile` lookup first, then an identity lookup
 * over `fileToModulesMap` for native aliases, physical targets or
 * case-equivalent spellings. A nonempty exact result suppresses that fallback.
 *
 * When a batch caller supplies `lookup`, the first fallback miss builds a
 * per-graph reverse identity map once and shares one path-identity context
 * across all importers of that synchronous call, avoiding repeated `O(G)` scans
 * of `fileToModulesMap`.
 *
 * @evidence contracts/common.md#principled-implementation
 *   Vite's exact slash-normalized lookup is authoritative when populated; the
 *   exposed file map supplies remaining nodes whose filesystem identities match.
 * @evidence contracts/common.md#clear-and-simple-design
 *   This helper owns exact-then-identity lookup so invalidation and reload use
 *   one module-selection policy without inspecting opaque node fields.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   The fallback compares shared filesystem identity instead of guessing path
 *   equivalence from spelling or replacing a foreign graph method.
 * @evidence contracts/common.md#meaningful-documentation
 *   Native prose identifies the fast lookup, identity fallback and optional
 *   per-call batch index, separated from acknowledgments according to
 *   documentation guidance.
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Vite's exact lookup receives slash-normalized importer spelling. Fallback
 *   compares native identities from the shared filesystem resolver, including
 *   physical aliases and observed case policy, without rewriting host node data.
 * @evidence contracts/performance.md#efficient-algorithms
 *   A nonempty exact result copies D nodes without building a fallback index.
 *   With a batch `lookup`, the first fallback miss scans G file keys once to
 *   build a reverse identity map and subsequent misses look up in O(1) after
 *   resolving the importer identity. Standalone calls without `lookup` scan G
 *   keys once with a fresh identity context.
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   One synchronous transaction shares path, realpath, case observations and
 *   optional per-graph reverse index across importers of the same call. It ends
 *   with that call, so later lookups never reuse stale aliases.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   The synchronous lookup acquires no native handle or running task. Its
 *   identity maps and optional caller-owned reverse index become unreachable on
 *   return or throw; returned node references belong to their callers.
 */
export function selectModulesByFile(
  graph: ViteModuleGraphLike,
  importer: string,
  lookup?: {
    identities(): FilesystemPathIdentityContext;
    byIdentity?: Map<string, ViteModuleNodeLike[]>;
  },
): ViteModuleNodeLike[] {
  const direct = graph.getModulesByFile?.(importer.replace(/\\/g, "/"));
  if (direct !== undefined && direct.size !== 0) {
    return [...direct];
  }
  if (lookup !== undefined) {
    const identities = lookup.identities();
    let byIdentity = lookup.byIdentity;
    if (byIdentity === undefined) {
      byIdentity = new Map<string, ViteModuleNodeLike[]>();
      for (const [file, nodes] of graph.fileToModulesMap ?? []) {
        if (typeof file !== "string") continue;
        const key = pathIdentityKey(file, identities);
        let bucket = byIdentity.get(key);
        if (bucket === undefined) {
          bucket = [];
          byIdentity.set(key, bucket);
        }
        for (const entryToAppend of nodes) bucket.push(entryToAppend);
      }
      lookup.byIdentity = byIdentity;
    }
    return [...(byIdentity.get(pathIdentityKey(importer, identities)) ?? [])];
  }
  const identities = createHostPathIdentityContext();
  const identity = pathIdentityKey(importer, identities);
  const output: ViteModuleNodeLike[] = [];
  for (const [file, nodes] of graph.fileToModulesMap ?? []) {
    if (
      typeof file === "string" &&
      pathIdentityKey(file, identities) === identity
    ) {
      for (const entryToAppend of nodes) output.push(entryToAppend);
    }
  }
  return output;
}
