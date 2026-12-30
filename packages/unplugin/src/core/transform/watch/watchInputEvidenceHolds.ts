import { DEFAULT_FILESYSTEM_OPERATIONS } from "../filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscTransformFilesystemOperations } from "../filesystem/TtscTransformFilesystemOperations";
import { matchesDiscoveryManifest } from "../inputs/matchesDiscoveryManifest";
import type { TtscWatchInputEvidence } from "./TtscWatchInputEvidence";
import type { TtscWatchInputKeyBaseline } from "./TtscWatchInputKeyBaseline";
import { watchInputEvidenceMatchesBaseline } from "./watchInputEvidenceMatchesBaseline";

/**
 * Whether the recorded evidence of an input holds beside a baseline just taken
 * of it: the answer `watchInputEvidenceMatchesDisk` gives without one.
 *
 * A baseline holds the bytes of a file as one hash. A package manifest that
 * plugin discovery alone read also holds while the members it read do, so one
 * whose bytes moved is read again and compared by them (samchon/ttsc#3938).
 *
 * @param file The path the baseline was taken of.
 * @evidence contracts/common.md#principled-implementation Every fact beside the bytes, the identity among them, still has to agree with the baseline, and the producer's projection decides for the bytes.
 * @evidence contracts/common.md#clear-and-simple-design The baseline comparison and the manifest comparison keep their owners, and this joins them for the observer and Metro.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Only a recorded projection excuses moved bytes. A manifest without one has changed.
 * @evidence contracts/common.md#meaningful-documentation The prose states why a baseline cannot answer for a manifest.
 * @evidence contracts/portability.md#os-neutral-implementation The manifest is read through the supplied view, and the baseline owner compares native identities.
 * @evidence contracts/performance.md#efficient-algorithms The manifest is read only after its bytes moved, once per call.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller's round owns the baseline and decides when to ask.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
 */
export function watchInputEvidenceHolds(
  file: string,
  evidence: TtscWatchInputEvidence,
  baseline: TtscWatchInputKeyBaseline,
  filesystem: TtscTransformFilesystemOperations = DEFAULT_FILESYSTEM_OPERATIONS,
): boolean {
  if (watchInputEvidenceMatchesBaseline(evidence, baseline)) return true;
  const state = evidence?.state;
  return (
    state?.codec === "host" &&
    typeof state.manifest === "string" &&
    "hostHash" in baseline &&
    watchInputEvidenceMatchesBaseline(
      { ...evidence, state: { codec: "host", hash: baseline.hostHash } },
      baseline,
    ) &&
    matchesDiscoveryManifest(file, state.manifest, filesystem)
  );
}
