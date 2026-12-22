import path from "node:path";

import { SourceBuildCacheLayout } from "../source/SourceBuildCacheLayout";

/**
 * Allocate the folder of a typed descriptor evaluation in the best parent.
 *
 * A generated TypeScript entry reaches the descriptor by a relative path, which
 * no path between two Windows volumes can be. System temporary folders on the
 * descriptor's volume come first, then the record store's folder there, then
 * the other volumes. A parent that refuses the allocation leaves the rest
 * eligible.
 *
 * @evidence contracts/common.md#principled-implementation The order follows what the generated entry can reach; only the refusals of a protected location advance to another parent.
 * @evidence contracts/common.md#clear-and-simple-design The caller supplies qualified parents and the allocation, so this function holds the order alone.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Any other failure is thrown at once, and the first refusal is reported when every parent refused.
 * @evidence contracts/common.md#meaningful-documentation The prose gives the reason of the order, which the loop cannot show.
 * @evidence contracts/portability.md#os-neutral-implementation Volumes are compared by the path rules of the running system, which a caller can state.
 * @evidence contracts/performance.md#efficient-algorithms Each parent is tried once, and the record store's is computed only when it is needed.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each evaluation owns a new folder.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The allocated folder passes to the caller, which removes it.
 *
 * @param props.source Folder of the descriptor.
 * @param props.candidates Qualified temporary folders, best first, read lazily.
 * @param props.recordParent Qualified folder of the record store, if any.
 * @param props.allocate Creates the evaluation's folder in a parent.
 * @param props.paths Path rules, those of the running system by default.
 * @returns The new folder, or `undefined` when there was no parent at all.
 */
export function allocateEvaluationDirectory(props: {
  source: string;
  candidates: Iterable<{ readonly directory: string }>;
  recordParent: () => string | undefined;
  allocate: (parent: string) => string;
  paths?: Pick<path.PlatformPath, "isAbsolute" | "relative">;
}): string | undefined {
  const { isAbsolute, relative } = props.paths ?? path;
  const near = (parent: string): boolean =>
    !isAbsolute(relative(props.source, parent));
  let refusal: { error: unknown } | undefined;
  function* parents(): Generator<string> {
    const distant = new Set<string>();
    for (const { directory } of props.candidates)
      if (near(directory)) yield directory;
      else distant.add(directory);
    const record = props.recordParent();
    if (record !== undefined && near(record)) yield record;
    yield* distant;
  }
  for (const parent of parents())
    try {
      return props.allocate(parent);
    } catch (error) {
      if (!SourceBuildCacheLayout.refusesDefaultPath(error)) throw error;
      refusal ??= { error };
    }
  if (refusal !== undefined) throw refusal.error;
  return undefined;
}
