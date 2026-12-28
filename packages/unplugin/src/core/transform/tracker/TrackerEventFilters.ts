/**
 * A tracker's own decision about an event below a directory it watches. The
 * exact-input trackers give `classify` alone; the project-directory tracker
 * gives the other three.
 */
export interface TrackerEventFilters {
  /**
   * The exact-input trackers' event decision. When present it is the only
   * filter applied.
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
   */
  membership?: (location: string, filename: string) => boolean;

  /** Whether a named `change` can add one unknown program path. */
  changeAddsMembership?: (location: string, filename: string) => boolean;

  /** Whether a named event can change compiler-consumed content. */
  content?: (location: string, filename: string) => boolean;
}
