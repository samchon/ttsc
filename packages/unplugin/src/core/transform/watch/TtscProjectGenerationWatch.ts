import type { TtscWatchInput } from "./TtscWatchInput";

/**
 * Register generation inputs and the local inputs of one module.
 *
 * The project path stays fixed when the generation owner changes. Call
 * `affected` for each module with one immutable set per change. Return false to
 * request flat registration.
 *
 * @evidence contracts/common.md#principled-implementation The callback receives the generation owner, its project and its input set, the module's input set, and the generation's invalidation predicate over its modules.
 * @evidence contracts/common.md#clear-and-simple-design The callback separates group registration from module dependency selection and reports whether it accepted the handoff.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Refusal keeps the flat dependency handoff. Joining a group still supplies module-local inputs and the affected predicate.
 * @evidence contracts/common.md#meaningful-documentation The comment explains the two input sets, the predicate and the return value.
 * @evidence contracts/portability.md#os-neutral-implementation Both input sets carry native watch spellings, and the predicate receives native spellings reported by the observer.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The declaration supplies a callback shape. Its implementation owns registration costs.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The host decides whether its generation registrations can be shared.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The declaration retains no input set or native watcher.
 */
export type TtscProjectGenerationWatch = (
  owner: string,
  project: string,
  inputs: readonly TtscWatchInput[],
  local: readonly TtscWatchInput[],
  affected: (file: string, changed: ReadonlySet<string>) => boolean,
) => boolean;
