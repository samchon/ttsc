import type { TrackerEventFilters } from "../TrackerEventFilters";
import type { TtscProjectMutationTracker } from "../TtscProjectMutationTracker";
import { recordTrackerEvent } from "../recordTrackerEvent";
import type { WatchBrokerSink } from "./WatchBrokerSink";

/**
 * The sink a tracker's brokered watches report to: what each message of the
 * isolated watch process means to a generation's tracker.
 *
 * - An event leaves the witness that the tracker's own filters give it
 *   (`recordTrackerEvent`).
 * - An event the child could not place is a membership change of unknown kind.
 * - A failed watch fails the tracker, so its silence is never read as proof.
 * - A gap leaves the tracker hearing everything after it, so it is marked
 *   unverified, and its silence proves nothing until a delivery proves the
 *   recorded state again (samchon/ttsc#1425).
 * - A drain's verdict replaces the tracker's unproven set (samchon/ttsc#1453).
 *
 * @param tracker The tracker the watches are registered for.
 * @param filters The tracker's event decision: the exact-input trackers'
 *   classifier, or the project-directory tracker's membership, content, and
 *   new-membership filters.
 * @evidence contracts/common.md#principled-implementation
 *   Owner filters classify events; failed, gap and partial drain messages update
 *   different authority fields rather than pretending they are mutations.
 * @evidence contracts/common.md#clear-and-simple-design
 *   One sink adapts the broker protocol to tracker state, and
 *   `recordTrackerEvent` decides what an event means.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Unattributed events remain structural witnesses and failed coverage remains failed;
 *   the adapter neither suppresses events nor patches a foreign watcher.
 * @evidence contracts/common.md#meaningful-documentation
 *   Native message list and parameter comments distinguish each verdict and
 *   classifier precedence under the documentation skill.
 * @evidence contracts/portability.md#os-neutral-implementation
 *   OS-neutral event construction uses node:path and owner-translated directory
 *   spellings; native drop and probe semantics are explicit protocol inputs.
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   The sink retains its tracker and owner filters until registration retirement.
 *   A supplied unproven-directory Set transfers to the tracker and is replaced
 *   by subsequent drain verdicts; the tracker close retires its registration.
 * @evidence contracts/performance.md#efficient-algorithms Each message follows one handler; named events include native path construction, delegated owner classification and bounded witness recording. Those costs follow path text and the owner's scope indexes, not the adapter's statement count.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each tracker has its own sink, and events are effects rather than computations to share.
 */
export function brokeredTrackerSink(
  tracker: TtscProjectMutationTracker,
  filters: TrackerEventFilters = {},
): WatchBrokerSink {
  return {
    event(directory, filename, eventType) {
      recordTrackerEvent(tracker, filters, directory, filename, eventType);
    },
    failed() {
      tracker.failed = true;
    },
    gap() {
      tracker.unverified = true;
    },
    unattributed() {
      tracker.membershipChanged = true;
    },
    unproven(directories) {
      if (directories === undefined) delete tracker.unproven;
      else tracker.unproven = directories;
    },
  };
}
