import path from "node:path";

import type { TtscCachedProjectTransform } from "../cache/TtscCachedProjectTransform";
import { resultFilesystem } from "../cache/resultFilesystem";
import { derivationIdentity } from "../envelope/derivationIdentity";
import { envelopeDerivation } from "../envelope/envelopeDerivation";
import { hostInputRealpath } from "../inputs/hostInputRealpath";
import { sameHostInputRealpath } from "../inputs/sameHostInputRealpath";

/**
 * Re-check graph-owned physical identities in complete-snapshot fallback.
 *
 * Predicate-bearing spellings are already replayed by their owning validator;
 * this pass handles only legacy graph realpath witnesses outside the caller's
 * verified host tracker coverage. A plain file resolves with its directory,
 * once per directory and proof (samchon/ttsc#1971).
 *
 * @evidence contracts/common.md#principled-implementation Each recorded legacy physical target must still match under the generation's identity context; predicate observations retain their independent native semantics.
 * @evidence contracts/common.md#clear-and-simple-design This pass owns only the physical half of legacy external snapshot fallback rather than duplicating predicate replay.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Byte equality cannot excuse a changed physical target, and aliases are not skipped merely because another spelling shares an identity.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain the fallback's legacy scope and why predicate-bearing inputs are excluded.
 * @evidence contracts/portability.md#os-neutral-implementation Native realpath is compared through actual filesystem identity policy rather than lowercasing paths or inferring case sensitivity from Windows.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The directory answers end with the pass; it borrows generation records and retains no handle or historical result.
 * @evidence contracts/performance.md#efficient-algorithms
 *   Materializes recorded target keys for the empty check, then scans external
 *   spellings until a mismatch. Predicate and currently proven spellings skip
 *   legacy proof. Other entries pay native identity and realpath observation
 *   comparison, including uncached native components/case and path text. One
 *   lstat per entry lets plain files share one resolution per directory.
 *   No source content or recursive directory enumeration is performed here.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Complete snapshot admission owns shared proof and adoption; this pass contributes one physical-target verdict.
 */
export function matchesExternalInputRealpaths(
  /**
   * Generation retaining legacy target witnesses and separately replayed
   * predicates.
   */
  cached: TtscCachedProjectTransform,
  /** Whether this delivery's verified watcher proves this exact spelling. */
  provenByWatch?: (file: string) => boolean,
): boolean {
  const expected = cached.externalInputRealpaths;
  if (expected === undefined || Object.keys(expected).length === 0) return true;
  const state = envelopeDerivation(cached);
  const filesystem = resultFilesystem(cached.result);
  // A file that is no link itself lies where its directory does, so one
  // resolution answers for every plain file of the directory.
  const directories = new Map<string, string | null>();
  const resolve = (input: string): string | null => {
    const directory = path.dirname(input);
    try {
      if (filesystem.lstat(input).isSymbolicLink())
        return hostInputRealpath(input, filesystem);
    } catch {
      return hostInputRealpath(input, filesystem);
    }
    let physical = directories.get(directory);
    if (physical === undefined) {
      physical = hostInputRealpath(directory, filesystem);
      directories.set(directory, physical);
    }
    // A marker stands for a physical name Node cannot spell.
    return physical === null || physical.includes("\0")
      ? hostInputRealpath(input, filesystem)
      : path.join(physical, path.basename(input));
  };
  for (const input of cached.externalInputPaths ?? []) {
    if (provenByWatch?.(input) === true) continue;
    if (cached.externalInputObservations?.[path.resolve(input)] !== undefined) {
      continue;
    }
    const identity = derivationIdentity(state, input);
    if (!Object.prototype.hasOwnProperty.call(expected, identity)) continue;
    if (
      !sameHostInputRealpath(
        expected[identity],
        resolve(input),
        state.identityContext,
        filesystem,
      )
    ) {
      return false;
    }
  }
  return true;
}
