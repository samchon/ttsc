import type { ITtscGraphDump } from "../structures/ITtscGraphDump";
import type { ITtscGraphSnapshot } from "../structures/ITtscGraphSnapshot";

/**
 * What the wire decoders ask about a parsed value before they trust it.
 *
 * `GraphWireGuard.GENERATED` answers from the declared types; that answer exists
 * only in a build that ran the typia transform. A caller that supplies another
 * guard decides the answers, so the decoders' own order and diagnostics can be
 * observed from source.
 *
 * @internal
 * @evidence contracts/common.md#principled-implementation Each member is one question about the declared wire type, so version agreement and shape stay separate answers.
 * @evidence contracts/common.md#clear-and-simple-design One value carries every generated guard from the build to the two decoders.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A refused shape is thrown with its reason; no member reports a partial success.
 * @evidence contracts/common.md#meaningful-documentation Each member states its answer and its refusal.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation asks about parsed JSON values; no file, path or process.
 * @evidenceExclude contracts/performance.md#efficient-algorithms data shape only: it contains no loop or algorithm.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work data shape only: it computes nothing another request could share.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources data shape only: it holds no value or resource.
 */
export interface IGraphWireGuard {
  /** The schema version a dump declares, or `undefined` if it declares none. */
  readonly schemaVersion: (value: unknown) => number | undefined;

  /** The value as a dump. Throws an error naming the first wrong field. */
  readonly dump: (value: unknown) => ITtscGraphDump;

  /** The version a serve frame declares, or `undefined` if it declares none. */
  readonly protocolVersion: (value: unknown) => number | undefined;

  /** The value as a serve frame. Throws an error naming the first wrong field. */
  readonly snapshot: (value: unknown) => ITtscGraphSnapshot;
}
