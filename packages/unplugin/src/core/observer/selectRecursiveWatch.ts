import type { InputObserverOperations } from "./InputObserverOperations";
import { openIsolatedRecursiveWatch } from "./openIsolatedRecursiveWatch";
import { openRecursiveWatch } from "./openRecursiveWatch";

/**
 * The recursive watch an input observer opens on a host that supplies none.
 *
 * Windows uses ttsc's native completion-port helper, which excludes access-only
 * notifications and opens no Node fs-event handle (samchon/ttsc#1719). Do not
 * restore `fs.watch` there: reads can invalidate an unchanged generation, and
 * deleting a watched temporary tree can abort Node (samchon/ttsc#1411). MacOS
 * keeps each scope in its own brokered FSEventStream, whose dropped events are
 * reported instead of lost (samchon/ttsc#1418, samchon/ttsc#1425). Every other
 * platform uses the Linux watch helper.
 *
 * @param platform The platform the host runs on.
 * @evidence contracts/common.md#principled-implementation The choice follows which native backend reports loss and mutation on the platform.
 * @evidence contracts/common.md#clear-and-simple-design One comparison names the opener; each opener owns its backend.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No unsupported platform is given a guessed backend: the Linux helper's own absence fails the scope.
 * @evidence contracts/common.md#meaningful-documentation The paragraph states each platform's reason and the regressions a direct `fs.watch` would bring back.
 * @evidence contracts/portability.md#os-neutral-implementation Platform names select watcher capability here alone, so path rules elsewhere stay independent of them.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Two constant comparisons.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work It computes nothing worth keeping.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources It returns a module function and retains nothing.
 */
export function selectRecursiveWatch(
  platform: NodeJS.Platform = process.platform,
): InputObserverOperations["watch"] {
  return platform === "win32" || platform === "darwin"
    ? openIsolatedRecursiveWatch
    : openRecursiveWatch;
}
