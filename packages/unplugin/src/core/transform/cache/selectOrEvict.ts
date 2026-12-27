import type { ITtscCompilerTransformation } from "ttsc";

import type { TtscTransformedOutput } from "../envelope/TtscTransformedOutput";
import { selectTransformedSource } from "../envelope/selectTransformedSource";
import { TtscSharedPayloadError } from "../errors/TtscSharedPayloadError";
import type { TtscCachedProjectTransform } from "./TtscCachedProjectTransform";
import type { TtscTransformCache } from "./TtscTransformCache";
import { evictGeneration } from "./evictGeneration";
import { retainPassVerdict } from "./retainPassVerdict";

/**
 * Extract the transformed source, and decide what a throwing generation is.
 *
 * Envelope failure and per-module absence are distinct supported outcomes of
 * {@link selectTransformedSource}. A host `"exception"` or a compiler
 * `"failure"` means the compile produced nothing for anyone: inside a pass that
 * verdict is retained and replayed, because evicting it made every remaining
 * module repeat the whole-project transform instead of replaying that attempt
 * (samchon/ttsc#1303).
 *
 * Outside a pass the two part. A compiler failure is a function of the inputs
 * its generation recorded, the same snapshot a success records, so it stays
 * cached and the next delivery's admission serves it again or rejects it once
 * an input moved; evicting it made a dev server without passes recompile the
 * whole project once per module while one type error stood. An exception
 * recorded no such snapshot and may come from a transient host failure, so it
 * is evicted and a long-lived worker retries on its very next delivery.
 *
 * A `"success"` envelope that has no output for the module asking is the other
 * reason, and it is a fact about that one file: an ordinary condition for a
 * module the bundle reaches and the tsconfig program does not contain. It is
 * neither retained nor evicted. The error reaches the caller, and the
 * generation stays available for other modules. Other extraction errors also
 * propagate; eviction still depends on the envelope discriminator, not error
 * text or an assumption that every thrown value is typed per-module absence.
 *
 * A payload of an adopted generation that is missing or altered evicts the
 * generation, and the caller obtains another one (samchon/ttsc#2313).
 *
 * @evidence contracts/common.md#principled-implementation Compiler failure describes the whole generation, while absent output in a successful envelope describes only the requested module; retention respects that distinction. Only an exception, which recorded no input snapshot, is evicted outside a pass; a compiler failure stays subject to the same admission proof as a success.
 * @evidence contracts/common.md#clear-and-simple-design The gate delegates source extraction and pass-verdict classification before choosing eviction, without duplicating envelope decoding.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A missing module neither fabricates output nor destroys a valid program generation to force a compensating compile.
 * @evidence contracts/common.md#meaningful-documentation Separate paragraphs explain generation-wide failure, pass scope, the failure/exception split outside a pass, and ordinary per-file absence so cleanup remains tied to the correct cause.
 * @evidence contracts/performance.md#efficient-algorithms
 *   Extraction performs native source identity lookup; an output miss can build
 *   an O(K) key/text index with delegated native resolution. Diagnostic failure
 *   formatting scans rendered text, and missing-output reporting traverses
 *   reachable config references/reads before constructing its path message.
 *   Pass classification and guarded eviction add cache-key access and possible
 *   generation cleanup; no compilation is started by this gate.
 * @evidence contracts/performance.md#reuse-equivalent-work Valid output for other modules remains reusable after one absent module, one failed generation verdict is reused inside its declared pass, and a compiler failure outside a pass is reused under admission proof instead of being recompiled per module.
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   An exception outside retained pass scope transfers the current fulfilled
 *   generation to guarded cleanup attempts; pending settlement and native
 *   cleanup have their documented limits. A compiler failure and
 *   successful-envelope errors keep the one cached generation the key already
 *   owns until admission or a replacement evicts it. The output index and
 *   retained terminal data belong to their generation/promise, with
 *   key/text-dependent storage.
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Source selection uses the generation's actual filesystem identity context
 *   and config-reference addressing; cleanup invokes its native capabilities.
 *   Original module/config spelling remains diagnostic context, distinct from
 *   physical comparison keys, without OS-name case or alias assumptions.
 */
export function selectOrEvict(
  /** Cache owning the selected promise, if any. */
  cache: TtscTransformCache | undefined,
  /** Opaque configuration address for guarded retention/eviction. */
  key: string,
  /** Awaited producer owner; sibling replacements must remain intact. */
  generation: Promise<TtscCachedProjectTransform>,
  /** Pass scope for a failed verdict, or undefined for persistent retry. */
  epoch: number | undefined,
  props: {
    file: string;
    wholeEnvironment?: string;
    projectRoot: string;
    result: ITtscCompilerTransformation;
    tsconfig: string;
  },
): TtscTransformedOutput {
  try {
    return selectTransformedSource(props);
  } catch (error) {
    // The adopted generation can no longer be read, whatever its verdict.
    if (error instanceof TtscSharedPayloadError) {
      evictGeneration(cache, key, generation);
      throw error;
    }
    const verdict = retainPassVerdict(
      cache,
      key,
      generation,
      epoch,
      props.result,
      error,
      props.wholeEnvironment,
    );
    if (verdict !== undefined) {
      throw verdict;
    }
    // A generation that compiled fine and simply has no output for the module
    // asking is not a failed generation. Discarding it made every later module
    // recompile the whole project to reach the same answer, which is the cost
    // samchon/ttsc#1303 is about, for a bundle that merely reaches a file the
    // tsconfig program does not contain. A compiler failure is kept for the
    // same reason; admission proves it on each later delivery.
    if (props.result.type === "exception") {
      evictGeneration(cache, key, generation);
    }
    throw error;
  }
}
