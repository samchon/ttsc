import { listCompilerInputs } from "./listCompilerInputs";
import { locateUnresolvedImports } from "./locateUnresolvedImports";
import type { runCompilerListing } from "./runCompilerListing";

/**
 * What a watch asks the compiler on a thread of its own.
 *
 * @evidence contracts/common.md#principled-implementation Each name selects the one operation that answers it, on whichever thread it runs.
 * @evidence contracts/common.md#clear-and-simple-design The table is the only place that joins a question's name to its operation.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An unknown name has no operation and fails.
 * @evidence contracts/common.md#meaningful-documentation The prose states what a question is and what a request may hold.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The operations own every path and process.
 * @evidence contracts/performance.md#efficient-algorithms One lookup selects an operation.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Callers decide when an earlier answer still stands.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The constant table retains no request or answer.
 */
export namespace ListingQuestion {
  /**
   * The name a question crosses to its thread with.
   *
   * @evidence contracts/common.md#principled-implementation The names are the keys of the operation table.
   * @evidence contracts/common.md#clear-and-simple-design Deriving them leaves no second list to maintain.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A name without an operation does not compile.
   * @evidence contracts/common.md#meaningful-documentation The prose states why a question has a name.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation A name holds no path.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The type runs no code.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The type repeats no work.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The type retains nothing.
   */
  export type Name = keyof typeof operations;

  /**
   * The project and its build's options: data, so a thread can receive it. A
   * question about unresolved imports also carries what the build left so.
   *
   * @evidence contracts/common.md#principled-implementation The listing's own parameters define what a question carries.
   * @evidence contracts/common.md#clear-and-simple-design Every question carries the same values, and one adds the build it follows.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The types come from the operation, without an assertion.
   * @evidence contracts/common.md#meaningful-documentation The prose states why only data may be held.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The operations interpret the paths it carries.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The type runs no code.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The type repeats no work.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The type retains nothing.
   */
  export type Request = [
    project: Parameters<typeof runCompilerListing>[0],
    options: Parameters<typeof runCompilerListing>[1],
    built?: Parameters<typeof locateUnresolvedImports>[3],
  ];

  /**
   * What a question is answered with.
   *
   * @evidence contracts/common.md#principled-implementation The answer is the result of the operation the name selects.
   * @evidence contracts/common.md#clear-and-simple-design One conditional-free lookup serves every question.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The type follows the operation instead of restating it.
   * @evidence contracts/common.md#meaningful-documentation The prose states the relation to the question.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The operations spell the paths it carries.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The type runs no code.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The type repeats no work.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The type retains nothing.
   */
  export type Answer<Question extends Name> = ReturnType<
    (typeof operations)[Question]
  >;

  /**
   * The operation of each question. Each blocks its thread until the compiler
   * exits.
   */
  export const operations = {
    inputs: (...[project, options]: Request): string[] =>
      listCompilerInputs(project, options),
    unresolved: (
      ...[project, options, built]: Request
    ): ReturnType<typeof locateUnresolvedImports> =>
      locateUnresolvedImports(project, options, undefined, built),
  };
}
