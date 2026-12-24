import { HostInputObservationPhase } from "../../../plugin/internal/load/HostInputObservationPhase";
import type { TtscBuildResult } from "../../../structures/internal/TtscBuildResult";
import { joinWorkspaceInput } from "./joinWorkspaceInput";
import { observeWorkspaceInput } from "./observeWorkspaceInput";

/**
 * Add the files a plugin host or a plugin load read to a workspace input
 * record, in its spelling: a digest, `directory` or `missing`.
 *
 * A file reported without what it held is observed now. The answer then cannot
 * prove a later reuse, and neither can a file two reports disagree about, which
 * the record keeps as moved (`joinWorkspaceInput`).
 *
 * @param inputs The record that grows.
 * @param result The reported files and what each held.
 * @param watch Another record that takes the same entries.
 * @returns Whether every entry is what its reader observed.
 * @evidence contracts/common.md#principled-implementation Each entry repeats the reader's own observation, and only a missing one is taken here.
 * @evidence contracts/common.md#clear-and-simple-design One conversion serves the plugin loads and every lane that runs a host.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A late or a conflicting observation is never reported as proof.
 * @evidence contracts/common.md#meaningful-documentation The comment states the spellings and when the answer is false.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Paths pass through as the host reported them.
 * @evidence contracts/performance.md#efficient-algorithms One pass over the files; a file is read only when its reader reported no content.
 * @evidence contracts/performance.md#reuse-equivalent-work The reader's digest stands for another read.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns both records.
 */
export function recordHostInputs(
  inputs: Record<string, string>,
  result: Pick<TtscBuildResult, "hostInputs" | "hostInputHashes">,
  watch?: Record<string, string>,
): boolean {
  let complete = true;
  for (const file of result.hostInputs ?? []) {
    const hash = result.hostInputHashes?.[file];
    const observed =
      hash === HostInputObservationPhase.DIRECTORY_HASH
        ? "directory"
        : typeof hash === "string"
          ? "sha256:" + hash
          : hash === null
            ? "missing"
            : observeWorkspaceInput(file, "sha256:");
    if (
      hash === undefined ||
      (inputs[file] !== undefined && inputs[file] !== observed)
    )
      complete = false;
    joinWorkspaceInput(inputs, file, observed);
    if (watch) joinWorkspaceInput(watch, file, observed);
  }
  return complete;
}
