import type { ITtscCompilerTransformation } from "ttsc";

import type { TtscTransformFilesystemOperations } from "../filesystem/TtscTransformFilesystemOperations";

/**
 * Whether one metadata probe proves an observation that recorded only that its
 * path was missing (samchon/ttsc#1966).
 *
 * Module resolution records each absent candidate it tried: a `false` file or
 * directory answer, a `missing` stat or a failed read. When every recorded fact
 * is such an answer, a path that is still missing satisfies all of them. One
 * `lstat` failing with `ENOENT` or `ENOTDIR` proves that, where the full replay
 * paid a failing `lstat`, `stat` and second `lstat` on every delivery and never
 * earned a reusable signature.
 *
 * Any other answer returns `false` and leaves the decision to the full replay:
 * an existing entry, a dangling link or an access error. A directory where the
 * compiler recorded `fileExists: false` therefore keeps its recorded meaning. A
 * recorded real path also needs the replay, because TypeScript-Go answers a
 * missing path's real-path query with its own spelling rather than a failure.
 *
 * @evidence contracts/common.md#principled-implementation A path that lstat reports missing or unreachable has no file, directory, stat kind or readable content, so it matches every absence-only fact; a recorded real path is replayed because the compiler answers it with the input spelling; any other state is decided by the full observation replay.
 * @evidence contracts/common.md#clear-and-simple-design One predicate classifies absence-only observations and probes once; callers keep their replay and signature logic for every other case.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Only ENOENT and ENOTDIR prove absence; access errors, links and existing entries never pass as unchanged.
 * @evidence contracts/common.md#meaningful-documentation The comment lists the absence facts, the single probe that proves them and the cases left to the replay.
 * @evidence contracts/portability.md#os-neutral-implementation The probe goes through the generation's filesystem view and reads only portable error codes; lstat leaves the final component unresolved on every platform.
 * @evidence contracts/performance.md#efficient-algorithms Classification inspects a fixed set of observation fields; proof costs one metadata call that replaces three failing calls of the replay.
 * @evidence contracts/performance.md#reuse-equivalent-work Nothing is cached: a missing path has no signature to reuse, so each delivery probes once.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The predicate retains nothing and opens no handle.
 */
export function provesRecordedAbsence(
  /** Native spelling the compiler queried. */
  file: string,
  /** The compiler's recorded answers for that spelling. */
  observation: ITtscCompilerTransformation.IInputObservation,
  /** The generation's coherent filesystem view. */
  filesystem: TtscTransformFilesystemOperations,
): boolean {
  if (
    (observation.nativePredicates?.length ?? 0) !== 0 ||
    observation.accessibleEntries !== undefined ||
    observation.directoryLinks !== undefined ||
    observation.fileExists === true ||
    observation.directoryExists === true ||
    (observation.stat !== undefined && observation.stat !== "missing") ||
    observation.readFile?.ok === true ||
    observation.realpath !== undefined ||
    (observation.fileExists === undefined &&
      observation.directoryExists === undefined &&
      observation.stat === undefined &&
      observation.readFile === undefined)
  )
    return false;
  try {
    filesystem.lstat(file);
    return false;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    return code === "ENOENT" || code === "ENOTDIR";
  }
}
