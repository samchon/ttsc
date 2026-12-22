import path from "node:path";

import { PROJECT_RECORD_DIRECTORY } from "../../bridge/PROJECT_RECORD_DIRECTORY";
import { prepareProjectRecordDirectory } from "../../bridge/prepareProjectRecordDirectory";
import type { TtscTransformHooks } from "./TtscTransformHooks";
import { projectRecordDirectories } from "./projectRecordDirectories";

/**
 * Acquire the host's record directories before a generation observes inputs.
 *
 * A record is handed over after capture. Creating its parent then would change
 * a native directory witness that includes the host root. Only the first usable
 * parent is acquired here. This creates no record and proves no writability.
 * Failed acquisition remains subject to the existing writer's fallback, warning
 * and watching-error policy.
 *
 * A pass prepares each storage once (samchon/ttsc#2428). A failed attempt is not
 * remembered, so storage repaired during the pass is used. The writer prepares
 * the directory again when it writes, so a removed one returns.
 *
 * @param project The current host's optional record registration owner.
 * @param prepared The storage the pass prepared so far, extended here.
 * @evidence contracts/common.md#principled-implementation Owned parent acquisition precedes generation observation; actual record writes and refusals retain their existing owner.
 * @evidence contracts/common.md#clear-and-simple-design One common transform boundary prepares both accepted record locations without changing adapter path conventions.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No input witness is excluded and no failed mkdir is treated as a successful record handoff.
 * @evidence contracts/common.md#meaningful-documentation Acquisition, later fallback and the absence of a writability promise are separated explicitly.
 * @evidence contracts/portability.md#os-neutral-implementation Native joins and recursive mkdir retain each host's supplied path and platform errors.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources No handle, timer, task or cache is retained; persistent directories belong to the existing record lifetime.
 * @evidence contracts/performance.md#efficient-algorithms At most two recursive mkdir calls precede selection, with native ancestor traversal and path text allocation; no directory listing, record serialization or compiler invocation is added.
 * @evidence contracts/performance.md#reuse-equivalent-work The caller's set shares one success inside a pass; failures, repeated deliveries and later passes attempt it again.
 */
export function prepareProjectRecordDirectories(
  project: TtscTransformHooks["project"],
  prepared?: Set<string>,
): void {
  if (project === undefined) return;
  const directories = projectRecordDirectories(project);
  const storage = JSON.stringify(directories);
  if (prepared?.has(storage)) return;
  for (const { directory, privateStorage } of directories) {
    try {
      prepareProjectRecordDirectory(
        path.join(directory, PROJECT_RECORD_DIRECTORY),
        privateStorage,
      );
      prepared?.add(storage);
      return;
    } catch {
      // Preparation cannot decide whether the later record can be written.
      // The existing writer owns its actual error and fallback semantics.
    }
  }
}
