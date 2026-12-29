import type { FilesystemPathIdentityContext } from "ttsc/path-identity";

import type { TtscTransformFilesystemOperations } from "../filesystem/TtscTransformFilesystemOperations";
import { graphInputStateHash } from "../inputs/graphInputStateHash";
import { hostInputRealpath } from "../inputs/hostInputRealpath";
import { hostInputStateHash } from "../inputs/hostInputStateHash";
import { matchesDiscoveryManifest } from "../inputs/matchesDiscoveryManifest";
import { matchesGraphInputObservation } from "../inputs/matchesGraphInputObservation";
import { sameHostInputRealpath } from "../inputs/sameHostInputRealpath";
import { MISSING_INPUT_STATE } from "./MISSING_INPUT_STATE";
import type { TtscInputRecord } from "./TtscInputRecord";

/**
 * Whether one input is still in its recorded state.
 *
 * A generation in memory and a record in a file ask this one question, so an
 * edit that leaves the first valid cannot count as a change for the second
 * (samchon/ttsc#3938).
 *
 * Each codec is compared the way it was recorded. The compiler's predicates are
 * replayed. The text of a graph input counts together with its physical target.
 * A host input counts by its bytes, and a package manifest that plugin
 * discovery alone read also by the members it read.
 *
 * @param current What the caller just read of the file, taken instead of
 *   another read. A codec ignores what it does not compare.
 * @evidence contracts/common.md#principled-implementation Each codec repeats its own observation. Equal text does not excuse a moved physical target, and a file that cannot be read equals only a recorded absence.
 * @evidence contracts/common.md#clear-and-simple-design One comparison serves the generation and the stored record; the owner of each codec makes the observation.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Moved bytes are excused only by a recorded projection of the manifest.
 * @evidence contracts/common.md#meaningful-documentation The prose states why there is one comparison, and what each codec compares.
 * @evidence contracts/portability.md#os-neutral-implementation Files are read through the given view, and its identity context compares physical targets.
 * @evidence contracts/performance.md#efficient-algorithms Only the recorded codec is observed. The physical target comes first, so a moved one costs no read of the text, and the manifest is read again only after its bytes moved.
 * @evidence contracts/performance.md#reuse-equivalent-work A reading that the caller made for the same decision replaces the equal one here.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
 */
export function recordedStateHolds(
  file: string,
  state: TtscInputRecord["state"],
  filesystem: TtscTransformFilesystemOperations,
  identities: FilesystemPathIdentityContext,
  current: {
    /** State of the bytes, as `hostInputStateHash` answers it. */
    hash?: string | null;

    /** Physical target, as `hostInputRealpath` answers it. */
    realpath?: string | null;
  } = {},
): boolean {
  if (state.codec === "predicates")
    return matchesGraphInputObservation(
      file,
      state.observation,
      filesystem,
      identities,
    );
  if (state.codec === "graph")
    return (
      sameHostInputRealpath(
        state.realpath,
        current.realpath === undefined
          ? hostInputRealpath(file, filesystem)
          : current.realpath,
        identities,
        filesystem,
      ) &&
      state.hash ===
        (graphInputStateHash(file, filesystem) ?? MISSING_INPUT_STATE)
    );
  const hash =
    current.hash === undefined
      ? hostInputStateHash(file, filesystem)
      : current.hash;
  return (
    state.hash === (hash ?? MISSING_INPUT_STATE) ||
    (hash !== null &&
      state.manifest !== undefined &&
      matchesDiscoveryManifest(file, state.manifest, filesystem))
  );
}
