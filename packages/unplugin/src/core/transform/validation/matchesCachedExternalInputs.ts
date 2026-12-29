import path from "node:path";

import type { TtscCachedProjectTransform } from "../cache/TtscCachedProjectTransform";
import { resultFilesystem } from "../cache/resultFilesystem";
import { derivationIdentity } from "../envelope/derivationIdentity";
import { envelopeDerivation } from "../envelope/envelopeDerivation";
import { discoveryManifestHolds } from "../inputs/discoveryManifestHolds";
import { graphInputStateHash } from "../inputs/graphInputStateHash";
import { hostInputRealpath } from "../inputs/hostInputRealpath";
import { hostInputStateHash } from "../inputs/hostInputStateHash";
import { matchesGraphInputObservation } from "../inputs/matchesGraphInputObservation";
import { provesRecordedAbsence } from "../inputs/provesRecordedAbsence";
import { MISSING_INPUT_STATE } from "./MISSING_INPUT_STATE";
import { TtscInputLocations } from "./TtscInputLocations";
import { proveWithMetadataSignature } from "./proveWithMetadataSignature";

/**
 * Re-check a cached mixed graph/dependency input set with its owning codec,
 * accepting exact current notification coverage where the caller has it and
 * reusing the recorded hash of any input whose metadata signature still holds
 * under a freshly minted same-device reference and reporting the signatures
 * this pass captured.
 *
 * The caller adopts those signatures only once every input is proven unchanged,
 * so a signature never outlives the content comparison that justified it.
 *
 * @evidence contracts/common.md#principled-implementation Each lexical spelling replays its predicates or owning content codec and resolves its own physical file; only stable separable metadata can replace that comparison, so aliases cannot answer for one another. Spellings resolving to one physical file now share that file's content read, which the codecs hash by content alone.
 * @evidence contracts/common.md#clear-and-simple-design One pass returns the aggregate verdict and earned signatures, leaving all-or-nothing adoption to its caller.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Recorded missing states and absent hash keys remain distinct from successful content proof; newer reads do not rewrite the authoritative recorded hashes.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs distinguish mixed codecs, clock-qualified reuse and caller-owned signature adoption before tags.
 * @evidence contracts/portability.md#os-neutral-implementation Lexical resolution remains separate from derivation identity, and native predicate/content reads use the result's filesystem operations.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The returned signature DTO transfers to the generation owner; this pass retains no independent cache or native resource.
 * @evidence contracts/performance.md#efficient-algorithms
 *   Scans the recorded spelling population and returns immediately on the first
 *   mismatch, skipping remaining metadata, realpath and content-hash IO because
 *   callers discard earned signatures unless every input matches. Exact
 *   notification proof can settle an input immediately. Each remaining input
 *   pays path/identity and initial native metadata work; a qualified signature
 *   skips replay and recapture. Formatting follows path/bigint text. Replay
 *   hashes selected bytes or collects predicate failures/listings, then
 *   recaptures metadata for earned signatures. An observed real path adds one
 *   resolution per distinct directory. Earned signature storage grows with
 *   successful observed spellings; legacy fallback also materializes the
 *   recorded hash key array.
 * @evidence contracts/performance.md#reuse-equivalent-work The generation's unchanged separable signatures share prior content validation; changed metadata or clock ordering requires replay, read once per codec and physical file in this pass, and adopted signatures come only from a completely successful caller verdict.
 */
export function matchesCachedExternalInputs(
  /** Generation recording lexical inputs, distinct codecs and earned signatures. */
  cached: TtscCachedProjectTransform,
  /** Whether this delivery's verified watcher proves this exact spelling. */
  provenByWatch?: (file: string) => boolean,
  /** Where inputs lie, shared by the deliveries of one drain round. */
  locations: TtscInputLocations = new TtscInputLocations(cached),
): {
  /** Whether every recorded external spelling still matches its authority. */
  matches: boolean;

  /** Earned metadata witnesses adopted only after aggregate proof succeeds. */
  signatures: Record<string, string>;
} {
  const signatures: Record<string, string> = {};
  const state = envelopeDerivation(cached);
  const graphRealpaths = cached.externalInputRealpaths ?? {};
  const filesystem = resultFilesystem(cached.result);
  const recordedHashes = cached.externalInputHashes ?? {};
  const recordedSignatures = cached.externalInputSignatures ?? {};
  // Content hashes this pass read, by codec and current physical file.
  const sharedReads = new Map<string, string | null>();
  // Compare each spelling against the recorded state under its own name. Two
  // spellings share one identity exactly when they selected one physical file
  // at generation time, which is the state a retarget ends, so neither may
  // answer for the other: skipping the second would leave a retargeted alias
  // unvalidated, and comparing them only through a shared key would let
  // whichever came first decide.
  for (const file of cached.externalInputPaths ??
    Object.keys(cached.externalInputHashes ?? {})) {
    if (provenByWatch?.(file) === true) continue;
    const spelling = path.resolve(file);
    const observation = cached.externalInputObservations?.[spelling];
    if (observation !== undefined) {
      if (provesRecordedAbsence(file, observation, filesystem)) continue;
      // The pass that resolves other inputs leaves these to their replay, so a
      // skipped replay needs their location here.
      const recorded = locations.recorded(file);
      const proof = proveWithMetadataSignature({
        file,
        filesystem,
        locationHolds: () =>
          recorded === undefined || locations.holds(file, recorded),
        recordedSignature: Object.prototype.hasOwnProperty.call(
          recordedSignatures,
          spelling,
        )
          ? recordedSignatures[spelling]
          : undefined,
        replay: () =>
          matchesGraphInputObservation(
            file,
            observation,
            filesystem,
            state.identityContext,
          ),
      });
      if (!proof.matched) {
        return { matches: false, signatures: {} };
      }
      if (proof.signature !== undefined) {
        signatures[spelling] = proof.signature;
      }
      continue;
    }
    const identity = derivationIdentity(state, file);
    // Reuse the recorded hash of an out-of-walk input whose signature still
    // equals the one captured around the read that proved it. The signature is
    // keyed by this exact spelling, so an alias of the same physical file
    // cannot answer for it.
    let hash: string | null = null;
    const recorded = locations.recorded(file);
    const proof = proveWithMetadataSignature({
      canEarnSignature: () => hash !== null,
      file,
      filesystem,
      locationHolds: () =>
        recorded === undefined ||
        !locations.needed(file, recorded) ||
        locations.holds(file, recorded),
      recordedSignature:
        Object.prototype.hasOwnProperty.call(recordedHashes, identity) &&
        Object.prototype.hasOwnProperty.call(recordedSignatures, spelling)
          ? recordedSignatures[spelling]
          : undefined,
      replay: () => {
        // Each spelling resolves on its own and the first one resolving to a
        // physical file reads it through its own spelling, as the filesystem
        // view answers; a later spelling resolving to that file now reuses the
        // read, since the codecs hash content alone. A metadata-only change
        // otherwise read an alias and its target twice in one delivery.
        const graph = Object.prototype.hasOwnProperty.call(
          graphRealpaths,
          identity,
        );
        const physical = hostInputRealpath(file, filesystem);
        const shared =
          physical === null
            ? undefined
            : `${graph ? "graph" : "host"}\0${physical}`;
        if (shared !== undefined && sharedReads.has(shared)) {
          hash = sharedReads.get(shared)!;
        } else {
          hash = graph
            ? graphInputStateHash(file, filesystem)
            : hostInputStateHash(file, filesystem);
          if (shared !== undefined) sharedReads.set(shared, hash);
        }
        return (
          Object.prototype.hasOwnProperty.call(recordedHashes, identity) &&
          (recordedHashes[identity] === (hash ?? MISSING_INPUT_STATE) ||
            // A manifest discovery alone read holds while its members do.
            (!graph &&
              hash !== null &&
              discoveryManifestHolds(cached.result, file, filesystem)))
        );
      },
    });
    if (!proof.matched) {
      return { matches: false, signatures: {} };
    }
    if (!proof.reused && proof.signature !== undefined) {
      signatures[spelling] = proof.signature;
    }
  }
  return { matches: true, signatures };
}
