import type { ITtscCompilerTransformation } from "ttsc";

/**
 * Every way in which a recorded compiler observation can differ from the disk.
 *
 * Each name, and the same name behind `graph-`, has its meaning in
 * `PROOF_FAILURE_KINDS`. A name that the table lacks does not compile where a
 * failed proof is recorded, so a new observation cannot be unknown to a
 * reader.
 *
 * @evidence contracts/common.md#principled-implementation The names of native predicates follow the kinds that the compiler records, and the others name the fact that moved.
 * @evidence contracts/common.md#clear-and-simple-design The replay produces these names, and the table of failure kinds gives them a meaning.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The union is closed, so no name can reach a reader that does not know it.
 * @evidence contracts/common.md#meaningful-documentation The prose states where a name gets its meaning and what happens to one without.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The type declares fixed names only.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The type has no computation at runtime.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The type has no work to reuse at runtime.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The type has no handle or retained state at runtime.
 */
export type TtscGraphInputObservationFailureKind =
  | "accessible-entries-changed"
  | "directory-exists-changed"
  | "file-exists-changed"
  | `native-${NativePredicate["kind"]}-changed`
  | "read-file-changed"
  | "realpath-changed"
  | "stat-changed";

type NativePredicate = NonNullable<
  ITtscCompilerTransformation.IInputObservation["nativePredicates"]
>[number];
