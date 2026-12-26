import type { ITtscCompilerTransformation } from "../../structures/ITtscCompilerTransformation";
import type { ResidentTransformDelta } from "./ResidentTransformDelta";

/**
 * Joins a resident transform answer that lists only its differences to the
 * answer it was made from.
 *
 * A resident host names each whole answer it gives. A caller that keeps the
 * named answer can send the name back with its next request, and the host then
 * answers with the {@link ResidentTransformDelta} from it. This keeps the
 * sections the difference is taken over, so the next difference joins to
 * exactly what the host holds. A filtered dependency report withdraws
 * completeness until a new whole answer arrives. The held records belong to the
 * result, so moving large texts out of memory keeps them out.
 *
 * @evidence contracts/common.md#principled-implementation Every section is joined by the rule the host follows when it takes the difference.
 * @evidence contracts/common.md#clear-and-simple-design Two functions hold and join; one helper copies a section.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A difference from an answer the caller does not hold fails instead of being read as whole.
 * @evidence contracts/common.md#meaningful-documentation The summary states the protocol the namespace completes.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Keys are compared as the host spelled them.
 * @evidence contracts/performance.md#efficient-algorithms Each join is linear in the held and changed entries.
 * @evidence contracts/performance.md#reuse-equivalent-work The held answer stands for every file the host left out.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The caller owns the held records; the namespace keeps none.
 */
export namespace ResidentTransformLineage {
  /**
   * The sections of a named answer that a difference is taken over.
   *
   * @evidence contracts/common.md#principled-implementation The record holds exactly the sections a difference is taken over and the name of their answer.
   * @evidence contracts/common.md#clear-and-simple-design One record per named answer.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Absent sections stay absent rather than empty.
   * @evidence contracts/common.md#meaningful-documentation Each member states what it holds.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation A record performs no operation.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A record runs no algorithm.
   * @evidence contracts/performance.md#reuse-equivalent-work The next join reads these records.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The records are the returned result's own, so a spilled text stays out of memory.
   */
  export interface IHeld {
    /** The name the host gave the answer. */
    generation: string;
    typescript: Readonly<Record<string, string>>;
    sourceMaps?: Readonly<
      Record<string, ITtscCompilerTransformation.ISourceMap>
    >;
    dependencies?: Readonly<Record<string, string[]>>;
    dependenciesComplete?: string[];
    /** The host can omit a list the decoder could only partly retain. */
    dependenciesIncomplete?: true;
  }

  /**
   * An answer's sections, possibly with a difference marker.
   *
   * @evidence contracts/common.md#principled-implementation The shape is the parsed envelope's sections a join reads.
   * @evidence contracts/common.md#clear-and-simple-design One record for whole and partial answers.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The difference marker is explicit, never inferred from missing entries.
   * @evidence contracts/common.md#meaningful-documentation Each member states what it holds.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation A record performs no operation.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A record runs no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A record shares no work.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the answer.
   */
  export interface IAnswer {
    typescript: Record<string, string>;
    sourceMaps?: Record<string, ITtscCompilerTransformation.ISourceMap>;
    dependencies?: Record<string, string[]>;
    dependenciesComplete?: string[];
    /** At least one list failed decoding in this response. */
    dependenciesIncomplete?: true;
    delta?: ResidentTransformDelta;
  }

  /**
   * Join `answer` to the answer it was made from.
   *
   * @param answer The host's answer; a whole answer is returned as it is.
   * @param held The answer the caller sent the name of.
   * @returns The whole answer, without the difference marker.
   * @throws When the answer is a difference from another answer than `held`,
   *   which only a host fault can produce.
   * @evidence contracts/common.md#principled-implementation The host's change and removal lists reconstruct the available entries. A loss in either generation withdraws both new and inherited completeness claims, since the decoder cannot resolve aliases.
   * @evidence contracts/common.md#clear-and-simple-design One function per answer; each section is one copy with the removals and changes applied.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A difference from an unknown answer fails instead of being read as whole.
   * @evidence contracts/common.md#meaningful-documentation The parameters, result and failure are documented.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Keys are compared as the host spelled them.
   * @evidence contracts/performance.md#efficient-algorithms Each section is copied once by descriptor, linear in its entries; no held text is read.
   * @evidence contracts/performance.md#reuse-equivalent-work The held entries stand for every file the host left out.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns both answers and the result.
   */
  export function join<T extends IAnswer>(
    answer: T,
    held: IHeld | undefined,
  ): Omit<T, "delta"> {
    const { delta, ...rest } = answer;
    if (delta === undefined) return rest;
    if (held === undefined || delta.base !== held.generation) {
      throw new Error(
        "ttsc: a resident transform answered with a difference from an answer the caller does not hold",
      );
    }
    const removed = delta.removed ?? {};
    const reprinted = new Set([
      ...(removed.typescript ?? []),
      ...Object.keys(answer.typescript),
    ]);
    const sourceMaps = joinEntries(
      held.sourceMaps,
      answer.sourceMaps,
      reprinted,
    );
    const dependencies = joinEntries(
      held.dependencies,
      answer.dependencies,
      new Set(removed.dependencies),
    );
    // An explicit new claim can refer to a damaged list held from any
    // previous difference. Only a whole answer resets that loss (#3237).
    const incomplete =
      held.dependenciesIncomplete || answer.dependenciesIncomplete;
    const dependenciesComplete = incomplete
      ? undefined
      : delta.same?.includes("dependenciesComplete")
        ? held.dependenciesComplete
        : answer.dependenciesComplete;
    const joined = {
      ...rest,
      typescript: joinEntries(
        held.typescript,
        answer.typescript,
        new Set(removed.typescript),
      )!,
    };
    delete joined.sourceMaps;
    delete joined.dependencies;
    delete joined.dependenciesComplete;
    return {
      ...joined,
      ...(incomplete ? { dependenciesIncomplete: true as const } : {}),
      ...(sourceMaps === undefined ? {} : { sourceMaps }),
      ...(dependencies === undefined ? {} : { dependencies }),
      ...(dependenciesComplete === undefined ? {} : { dependenciesComplete }),
    };
  }

  /**
   * Keep the sections of `answer` a later difference is taken over.
   *
   * @param generation The name the host gave `answer`.
   * @param answer A whole answer.
   * @returns The held sections, sharing their records with `answer`.
   * @evidence contracts/common.md#principled-implementation The held dependencies and their decoding status precede adapter additions. Holding the loss marker prevents a later difference from claiming a filtered list is complete.
   * @evidence contracts/common.md#clear-and-simple-design One record per named answer.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Absent sections stay absent.
   * @evidence contracts/common.md#meaningful-documentation The parameters and result are documented.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation No path is touched.
   * @evidence contracts/performance.md#efficient-algorithms Constant work; records are shared, not copied.
   * @evidence contracts/performance.md#reuse-equivalent-work The next join reuses these records.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The caller keeps the record only as long as it keeps the answer.
   */
  export function hold(generation: string, answer: IAnswer): IHeld {
    return {
      generation,
      typescript: answer.typescript,
      ...(answer.dependenciesIncomplete
        ? { dependenciesIncomplete: true as const }
        : {}),
      ...(answer.sourceMaps === undefined
        ? {}
        : { sourceMaps: answer.sourceMaps }),
      ...(answer.dependencies === undefined
        ? {}
        : { dependencies: answer.dependencies }),
      ...(answer.dependenciesComplete === undefined
        ? {}
        : { dependenciesComplete: answer.dependenciesComplete }),
    };
  }
}

/**
 * Copy `held` without the keys in `dropped`, then apply `changed`.
 *
 * Held entries are copied by property descriptor, not read: a caller may have
 * replaced a held text with a getter that reads it from disk, and the joined
 * record keeps that getter instead of reading every unchanged file. Entries are
 * defined, not assigned, so a file named like an `Object.prototype` member
 * stays an own entry.
 */
function joinEntries<T>(
  held: Readonly<Record<string, T>> | undefined,
  changed: Readonly<Record<string, T>> | undefined,
  dropped: ReadonlySet<string>,
): Record<string, T> | undefined {
  if (held === undefined && changed === undefined) return undefined;
  const joined: Record<string, T> = {};
  for (const key of Object.keys(held ?? {})) {
    if (dropped.has(key) || (changed && Object.hasOwn(changed, key))) continue;
    Object.defineProperty(joined, key, {
      ...Object.getOwnPropertyDescriptor(held, key)!,
      configurable: true,
      enumerable: true,
    });
  }
  for (const [key, value] of Object.entries(changed ?? {})) {
    Object.defineProperty(joined, key, {
      configurable: true,
      enumerable: true,
      value,
      writable: true,
    });
  }
  return joined;
}
