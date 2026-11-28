import path from "node:path";

import { PROJECT_RECORD_DIRECTORY } from "../bridge/PROJECT_RECORD_DIRECTORY";
import { localRecordStorage } from "../bridge/localRecordStorage";
import { farmRecordFallback } from "./farmRecordFallback";

/**
 * The tool directories Farm keeps its project records in, the one records are
 * written to first (samchon/ttsc#1942).
 *
 * Farm relates every watch file to its root and refuses one on another Windows
 * drive or below any `node_modules`. The private fallback on the root's drive
 * (`farmRecordFallback`) comes first. Otherwise the records live in
 * `<root>/.ttsc`, ttsc's own project-local directory, which project discovery
 * skips and `ttsc clean` removes (`localRecordStorage`). Both qualifying
 * locations are listed, so a build start proves the records a previous run left
 * in the other one, and an empty list means Farm can watch no record. The list
 * is produced on demand, so a writer that takes the first location never probes
 * the second.
 *
 * @param root Farm's configured root.
 * @evidence contracts/common.md#principled-implementation Each location is admitted only by its own qualification: the private fallback by its user-state checks and drive, `.ttsc` by its component checks.
 * @evidence contracts/common.md#clear-and-simple-design One ordered list serves the writer, the build start's proof and the persistent-cache decision.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No location below `node_modules` or on another drive is offered, because Farm cannot watch it.
 * @evidence contracts/common.md#meaningful-documentation The comment states the order, why both are listed and what an empty list means.
 * @evidence contracts/portability.md#os-neutral-implementation The private fallback's drive check uses native relative paths, and `.ttsc` lies inside the root on every platform.
 * @evidence contracts/performance.md#efficient-algorithms The fallback's naming is memoized by its provider; the local location, probed only when the caller reads past the first one, costs at most two lstat calls and one access check.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Storage qualification can change between calls.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Probing creates nothing and retains nothing.
 */
export function* farmRecordToolDirectories(
  root: string,
): Generator<{ directory: string; privateStorage: boolean }> {
  const fallback = farmRecordFallback(root);
  if (fallback !== undefined)
    yield { directory: fallback, privateStorage: true };
  const local = path.join(root, ".ttsc");
  if (localRecordStorage(path.join(local, PROJECT_RECORD_DIRECTORY), false))
    yield { directory: local, privateStorage: false };
}
