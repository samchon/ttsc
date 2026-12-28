/**
 * A tracker's own decision about an event below a directory it watches. The
 * exact-input trackers give `classify` alone; the project-directory tracker
 * gives the other three.
 *
 * @evidence contracts/common.md#principled-implementation Each member answers one question about a named event, and the tracker that watches the directory supplies the answer.
 * @evidence contracts/common.md#clear-and-simple-design One shape separates the decisions of the two kinds of trackers from the recording of the event, which has one owner.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An absent member filters nothing, so a tracker that lacks a rule records the event instead of dropping it.
 * @evidence contracts/common.md#meaningful-documentation The prose names which tracker gives which members, and each member states its question.
 * @evidence contracts/portability.md#os-neutral-implementation Members take native paths and names as the watch reports them; the shape assumes no separator or letter case.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The shape has no computation; each tracker owns the cost of its answers.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The shape shares no work.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The shape holds functions of its tracker and owns no resource.
 */
export interface TrackerEventFilters {
  /**
   * The exact-input trackers' event decision. When present it is the only
   * filter applied.
   *
   * @evidence contracts/common.md#principled-implementation The tracker knows its exact inputs, so it alone tells a change of one from an event beside them.
   * @evidence contracts/common.md#clear-and-simple-design One call gives the whole decision: a change, a mutation of the directory, or nothing.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An event without a name is asked about too, instead of being dropped.
   * @evidence contracts/common.md#meaningful-documentation The comment states that no other filter applies beside it.
   * @evidence contracts/portability.md#os-neutral-implementation The kind of event is passed on as the system reported it, and the name may be missing.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The declaration has no computation.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The declaration shares no work.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The declaration retains nothing.
   */
  classify?: (
    location: string,
    filename: string | null,
    eventType: string,
  ) => "change" | "mutation" | undefined;

  /**
   * Whether a named event can be a program membership change, for the
   * project-directory tracker, which watches whole directories and so has to
   * narrow what it hears.
   *
   * @evidence contracts/common.md#principled-implementation Only a path that the program could admit changes its membership; the project's own policy decides that.
   * @evidence contracts/common.md#clear-and-simple-design The question is about membership alone; content has a member of its own.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts It answers whether a change is possible, never that none happened.
   * @evidence contracts/common.md#meaningful-documentation The comment states why a tracker of whole directories has to narrow its events.
   * @evidence contracts/portability.md#os-neutral-implementation The directory and the name arrive apart, so the tracker joins them by native rules.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The declaration has no computation.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The declaration shares no work.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The declaration retains nothing.
   */
  membership?: (location: string, filename: string) => boolean;

  /**
   * Whether a named `change` can add one unknown program path.
   *
   * @evidence contracts/common.md#principled-implementation A system can report a new file as a plain change, so a path that the tracker does not know yet can be an addition.
   * @evidence contracts/common.md#clear-and-simple-design The question is asked for changes alone; a rename goes to `membership`.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An unknown path is reported as possible instead of being taken for an edit.
   * @evidence contracts/common.md#meaningful-documentation The comment names the kind of event and the one case it looks for.
   * @evidence contracts/portability.md#os-neutral-implementation It covers systems whose watch tells a new file only as a change.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The declaration has no computation.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The declaration shares no work.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The declaration retains nothing.
   */
  changeAddsMembership?: (location: string, filename: string) => boolean;

  /**
   * Whether a named event can change compiler-consumed content.
   *
   * @evidence contracts/common.md#principled-implementation Only files that the compiler consumes can make its output old, and the tracker knows which those are.
   * @evidence contracts/common.md#clear-and-simple-design The question is about content alone and leaves membership to its own members.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts It answers whether a change is possible; the proof of an input still reads it.
   * @evidence contracts/common.md#meaningful-documentation The comment states the one question that the member answers.
   * @evidence contracts/portability.md#os-neutral-implementation The directory and the name arrive apart, so the tracker joins them by native rules.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The declaration has no computation.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The declaration shares no work.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The declaration retains nothing.
   */
  content?: (location: string, filename: string) => boolean;
}
