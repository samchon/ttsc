import type { FilesystemPathIdentityContext } from "ttsc/path-identity";

import type { ITtscProjectMembershipPolicy } from "../../tsconfig/ITtscProjectMembershipPolicy";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscTransformFilesystemOperations } from "../filesystem/TtscTransformFilesystemOperations";
import { createHostPathIdentityContext } from "../filesystem/createHostPathIdentityContext";
import type { TtscProjectInputHashSnapshot } from "./TtscProjectInputHashSnapshot";
import { collectProjectInputSnapshot } from "./collectProjectInputSnapshot";

/**
 * Hash admitted regular files and retain whether every attempted directory and
 * selected file was observed coherently. Cache-key hosts must reject an
 * incomplete set; this walk does not replace separate out-of-walk input proof.
 *
 * `@ttsc/metro` 0.41.2 and older import this helper and accept every later 0.41
 * release of this package, so it stays although only
 * `collectProjectInputHashes` calls it here.
 *
 * @evidence contracts/common.md#principled-implementation File-read and directory-enumeration completeness are jointly required before the hashes represent a reusable snapshot.
 * @evidence contracts/common.md#clear-and-simple-design The wrapper projects the detailed snapshot into the hash-plus-completeness shape needed by cache-key consumers rather than implementing another walk.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A readable subset cannot count as a complete program when enumeration or attribution failed.
 * @evidence contracts/common.md#meaningful-documentation The native comment requires cache-key hosts to reject incomplete observations and names the released package that keeps this helper public.
 * @evidence contracts/portability.md#os-neutral-implementation
 *   The selected root, membership policy, observing operations and native
 *   identity context pass unchanged to the snapshot producer. Omitted context
 *   uses host defaults; projection does not invent case/alias/backend policy.
 * @evidence contracts/performance.md#efficient-algorithms
 *   Projection is fixed work after the required walk: directory enumeration,
 *   admitted file reads/hashes and native identity/metadata observations scale
 *   with selected entries, path text and content bytes. The producer's full
 *   snapshot/witness storage is allocated even though this API returns two
 *   fields; delegation does not make that computation constant.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   Keeps no cache of its own and computes each value once.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   Acquires no handle, timer or retained state of its own.
 */
export function collectProjectInputHashSnapshot(
  projectRoot: string,
  identities: FilesystemPathIdentityContext = createHostPathIdentityContext(),
  filesystem: TtscTransformFilesystemOperations = DEFAULT_FILESYSTEM_OPERATIONS,
  policy?: ITtscProjectMembershipPolicy,
  /** Fresh for each observation, shared by its overlapping roots only. */
  observedFiles?: Map<string, { signature: string; hash: string }>,
): TtscProjectInputHashSnapshot {
  const snapshot = collectProjectInputSnapshot(
    projectRoot,
    identities,
    filesystem,
    undefined,
    {
      policy,
      observedFiles,
    },
  );
  return {
    complete: snapshot.complete && snapshot.directoryComplete,
    hashes: snapshot.hashes,
  };
}
