import { DiscoveryManifestProjection } from "ttsc/internal/compiler-input";

import type { TtscTransformFilesystemOperations } from "../filesystem/TtscTransformFilesystemOperations";

/**
 * Whether the current bytes of a package manifest have the discovery projection
 * a generation recorded for it. An edit to `scripts`, `description` or any
 * other member that plugin discovery never reads leaves the projection as it
 * is. Unreadable bytes match nothing.
 *
 * @evidence contracts/common.md#principled-implementation Equal projections mean equal discovery members, and the producer records one only for a manifest that nothing else read.
 * @evidence contracts/common.md#clear-and-simple-design The producer's own projection (`DiscoveryManifestProjection.of`) decides for a generation in memory and for a stored record alike.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed read refuses instead of standing for an unchanged manifest.
 * @evidence contracts/common.md#meaningful-documentation The prose names the members that may change and the refusal.
 * @evidence contracts/portability.md#os-neutral-implementation Bytes come from the supplied filesystem view, and the projection depends only on them.
 * @evidence contracts/performance.md#efficient-algorithms Callers ask only after a content hash moved; one read and one projection follow.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call observes the manifest as it is now; the caller's proof owns when to ask.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Bytes are call-local and no handle is kept.
 */
export function matchesDiscoveryManifest(
  file: string,
  projection: string,
  filesystem: TtscTransformFilesystemOperations,
): boolean {
  try {
    return (
      DiscoveryManifestProjection.of(filesystem.readFile(file)) === projection
    );
  } catch {
    return false;
  }
}
