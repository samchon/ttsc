import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";
import { DiscoveryManifestProjection } from "ttsc/internal/compiler-input";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscTransformFilesystemOperations } from "../filesystem/TtscTransformFilesystemOperations";

/**
 * Whether a host input whose content hash no longer matches its recorded one
 * still holds every member its generation read: a package manifest that plugin
 * discovery alone read, whose current bytes have the discovery projection the
 * generation recorded (`discoveryManifestProjections`). An edit to `scripts`,
 * `description` or any other member discovery never reads changes nothing the
 * generation depends on. Any other input, a generation that recorded no
 * projection for it, and unreadable bytes do not hold.
 *
 * @evidence contracts/common.md#principled-implementation The producer records a projection only for a manifest no reader outside discovery's member set read, and equal projections mean equal discovery members.
 * @evidence contracts/common.md#clear-and-simple-design The producer's own projection (`DiscoveryManifestProjection.of`) decides; the consumer supplies only the current bytes.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Without a recorded projection the whole-text comparison that failed stands, and a failed read refuses.
 * @evidence contracts/common.md#meaningful-documentation The prose names the recorded field, the members that may change and each refusal.
 * @evidence contracts/portability.md#os-neutral-implementation Bytes come from the supplied filesystem view; the projection depends only on them.
 * @evidence contracts/performance.md#efficient-algorithms Callers ask only after a content hash moved; one read and one projection of the manifest follow.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call observes the manifest as it is now; the caller's proof owns when to ask.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Bytes are call-local and no handle is kept.
 */
export function discoveryManifestHolds(
  result: ITtscCompilerTransformation,
  input: string,
  filesystem: TtscTransformFilesystemOperations = DEFAULT_FILESYSTEM_OPERATIONS,
): boolean {
  if (result.type === "exception") return false;
  const projection = result.discoveryManifestProjections?.[path.resolve(input)];
  if (projection === undefined) return false;
  try {
    return (
      DiscoveryManifestProjection.of(filesystem.readFile(input)) === projection
    );
  } catch {
    return false;
  }
}
