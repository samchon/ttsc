import type { TtscProjectDirectorySnapshot } from "../project/TtscProjectDirectorySnapshot";
import type { TtscExternalDependencyWitness } from "../validation/TtscExternalDependencyWitness";

/**
 * What the inputs held before a compile that the project overtook.
 *
 * An error of such a compile is still told once the attempts are spent. It is
 * about an earlier state than the one on the disk, so the state after the
 * compile must not stand for it: a repair that landed in between would then
 * count as known, and the error would stay until the next edit
 * (samchon/ttsc#4035).
 *
 * The compiler reports most reads itself, and those are the better evidence.
 * This state answers for the rest.
 *
 * @evidence contracts/common.md#principled-implementation Every state was read before the compile, so none can be newer than what the compile saw.
 * @evidence contracts/common.md#clear-and-simple-design One value holds the three kinds of input that the capture observes before a compile.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An error that was overtaken keeps its own state and is not dressed as current.
 * @evidence contracts/common.md#meaningful-documentation The prose states which error needs the state, what the later one would hide and which evidence goes first.
 * @evidence contracts/portability.md#os-neutral-implementation Project keys keep the captured identity protocol, and dependencies keep their native spelling.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The declaration has no computation.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The declaration has no work to share.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Only an overtaken error keeps it, as long as its generation lives, and it borrows what the capture read already.
 */
export interface TtscOvertakenState {
  /** Hashes of the project's files, under the keys of the walk. */
  inputHashes: Readonly<Record<string, string>>;

  /** The directories of the walk, which decide the root files. */
  projectDirectories: TtscProjectDirectorySnapshot[];

  /** Paths that only a plugin reports, by their resolved spelling. */
  dependencies: ReadonlyMap<string, TtscExternalDependencyWitness>;
}
