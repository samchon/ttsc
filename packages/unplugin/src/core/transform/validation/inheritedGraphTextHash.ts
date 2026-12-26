import path from "node:path";

import type { TtscCachedProjectTransform } from "../cache/TtscCachedProjectTransform";
import { derivationIdentity } from "../envelope/derivationIdentity";
import { envelopeDerivation } from "../envelope/envelopeDerivation";
import { InputStateHash } from "../inputs/InputStateHash";
import type { TtscInputMetadataEvidence } from "../inputs/TtscInputMetadataEvidence";

/**
 * The compiler text hash that the project's last accepted generation proved for
 * an input outside the walk, while the input's metadata still stands for it
 * (samchon/ttsc#2923).
 *
 * That generation recorded a signature only around a read that matched the
 * hash. An equal signature that the clock separates from any later write
 * therefore names the same bytes, so a new compile that read the same text
 * needs no read of the file after it. `undefined` sends the caller to the file:
 * the metadata moved or proves nothing, or the generation recorded another
 * codec, a manifest projection or no content.
 *
 * The hash says nothing about where the input lies. A link above it can move to
 * another path of the same file, so the caller still resolves the input.
 *
 * @evidence contracts/common.md#principled-implementation The signature and the hash come from one proven comparison, and current separable metadata must equal that signature before the hash is offered.
 * @evidence contracts/common.md#clear-and-simple-design One question selects the record that owns the spelling, predicate or legacy graph state.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A raw-byte hash, an untyped directory marker, a projected manifest and a missing state are never offered as compiler text.
 * @evidence contracts/common.md#meaningful-documentation The prose states why the hash holds, when none is offered and what the caller must still prove.
 * @evidence contracts/portability.md#os-neutral-implementation Signatures are keyed by the exact native spelling and hashes by the generation's own identity context.
 * @evidence contracts/performance.md#efficient-algorithms Constant lookups; a legacy graph input adds one memoized identity resolution.
 * @evidence contracts/performance.md#reuse-equivalent-work Every compile reads the libraries and packages of the project again unless their unchanged state is lent.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The generation is borrowed for the call and nothing is kept.
 */
export function inheritedGraphTextHash(
  /** The project's last accepted generation, if any. */
  generation: TtscCachedProjectTransform | undefined,
  /** Exact native spelling of the input. */
  input: string,
  /** Its metadata, observed after the current clock reference was minted. */
  current: TtscInputMetadataEvidence | undefined,
): string | undefined {
  const spelling = path.resolve(input);
  if (
    generation === undefined ||
    current?.separable !== true ||
    generation.externalInputSignatures?.[spelling] !== current.signature
  )
    return undefined;
  const observation = generation.externalInputObservations?.[spelling];
  if (observation !== undefined) {
    const read = observation.readFile;
    return read?.ok === true && read.manifestProjection === undefined
      ? read.hash
      : undefined;
  }
  // Legacy graph proofs cover directories too. Their marker cannot stand in
  // for a successful compiler read, even with the same metadata (#3343).
  const identity = derivationIdentity(envelopeDerivation(generation), input);
  if (!Object.hasOwn(generation.externalInputRealpaths ?? {}, identity))
    return undefined;
  const hash = generation.externalInputHashes?.[identity];
  return hash === InputStateHash.directory ? undefined : hash;
}
