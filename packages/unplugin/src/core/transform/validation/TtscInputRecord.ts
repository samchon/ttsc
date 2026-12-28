import type { TtscWatchInputState } from "../watch/TtscWatchInputState";

/**
 * What a generation recorded about one input, from the snapshot that owns it.
 *
 * @evidence contracts/common.md#principled-implementation The state keeps the codec it was recorded by, and the key says that the project walk owns it.
 * @evidence contracts/common.md#clear-and-simple-design A watch input, a comparison and a metadata signature all start from this one answer.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An input without a record has no value of this type.
 * @evidence contracts/common.md#meaningful-documentation Each member says what it holds and when it is absent.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The type performs no operation; its producer resolves names by the identity of the generation.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The type performs no work.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The type performs no work.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The type retains nothing.
 */
export interface TtscInputRecord {
  /** The recorded state with its codec. */
  state: Extract<
    TtscWatchInputState,
    { codec: "graph" | "host" | "predicates" }
  >;

  /** The project key of a file that the walk recorded; absent for the others. */
  projectKey?: string;
}
