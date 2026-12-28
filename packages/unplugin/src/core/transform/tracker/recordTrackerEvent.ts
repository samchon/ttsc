import path from "node:path";

import { ClockProbe } from "../clock/ClockProbe";
import type { TrackerEventFilters } from "./TrackerEventFilters";
import type { TtscProjectMutationTracker } from "./TtscProjectMutationTracker";
import { recordProjectChange } from "./recordProjectChange";
import { recordProjectMutation } from "./recordProjectMutation";

/**
 * Record what one watch event means to a tracker, whichever backend heard it.
 *
 * - A clock probe is this adapter's own write and means nothing.
 * - With the exact-input trackers' classifier, it alone decides between a
 *   mutation, a content change, and no recorded change.
 * - With the project-directory tracker's filters, a named event records
 *   membership when admitted and structural, or else content when admitted and
 *   no rename. Rejected membership can still withdraw authority through the
 *   filter.
 * - Every other event is a mutation, one without a name among them, since it may
 *   stand for lost events of any kind (samchon/ttsc#1424).
 *
 * @param directory The watched directory, in the tracker's spelling.
 * @param filename The name below it, or null for an event without one.
 * @param paths The path grammar of the tracker's filesystem view.
 * @evidence contracts/common.md#principled-implementation The tracker's filters decide what a path means, and this maps their answers to the two kinds of witness.
 * @evidence contracts/common.md#clear-and-simple-design The isolated watch process and the listeners of this process share one decision, so a tracker cannot answer differently by its backend.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Only this adapter's own probe is passed over; an unattributed event stays a structural witness.
 * @evidence contracts/common.md#meaningful-documentation The list names each kind of event and its witness.
 * @evidence contracts/portability.md#os-neutral-implementation The caller supplies the grammar of its view, so a foreign view joins its own paths.
 * @evidence contracts/performance.md#efficient-algorithms Each event asks at most three filters; the filters own their native observations.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Events are effects of one tracker rather than computations to share.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The witness recorders own the bounded sample; nothing else is kept.
 */
export function recordTrackerEvent(
  tracker: TtscProjectMutationTracker,
  filters: TrackerEventFilters,
  directory: string,
  filename: string | null,
  eventType: string,
  paths: Pick<typeof path, "join"> = path,
): void {
  const changed =
    filename === null ? directory : paths.join(directory, filename);
  if (ClockProbe.isPath(changed)) return;
  if (filters.classify !== undefined) {
    const verdict = filters.classify(directory, filename, eventType);
    if (verdict === "mutation") recordProjectMutation(tracker, changed);
    else if (verdict === "change") recordProjectChange(tracker, changed);
    return;
  }
  if (filename !== null && filters.membership !== undefined) {
    if (
      filters.membership(directory, filename) &&
      (eventType === "rename" ||
        filters.changeAddsMembership?.(directory, filename) === true)
    ) {
      recordProjectMutation(tracker, changed);
    } else if (
      eventType !== "rename" &&
      filters.content?.(directory, filename) === true
    ) {
      recordProjectChange(tracker, changed);
    }
    return;
  }
  recordProjectMutation(tracker, changed);
}
