import type { ITtscCompilerTransformReuse } from "./ITtscCompilerTransformReuse";

/**
 * Forward an initial lease or a previous result to `transformAsync`.
 *
 * Only callers with a result can certify what changed since that result.
 *
 * @evidence contracts/common.md#principled-implementation Only a request with a previous answer can describe changes since that answer (#3509).
 * @evidence contracts/common.md#clear-and-simple-design Forwarders and the compiler share the two request shapes.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An initial lease cannot certify changes to an absent generation.
 * @evidence contracts/common.md#meaningful-documentation The comment identifies the initial and subsequent calls.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The union adds only a lease identity and performs no path operations.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The type performs no computation.
 * @evidence contracts/performance.md#reuse-equivalent-work The initial lease lets the host keep the first result for the next request.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The owner releases the lease through TtscCompiler.release.
 */
export type TtscCompilerTransformRequest =
  | ITtscCompilerTransformReuse
  | {
      lease: object;
      previous?: never;
      programGeneration?: never;
      changed?: never;
      complete?: never;
      invalidate?: never;
    };
