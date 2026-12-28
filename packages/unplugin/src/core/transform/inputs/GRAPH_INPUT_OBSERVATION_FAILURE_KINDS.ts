/**
 * Every way in which a recorded compiler observation can differ from the disk.
 *
 * `graphInputObservationFailures` returns these names and no other. A reader
 * that sorts failures derives its names from this list, so a new observation
 * cannot be unknown to it.
 */
export const GRAPH_INPUT_OBSERVATION_FAILURE_KINDS = [
  "native-file-changed",
  "native-directory-changed",
  "native-entry-changed",
  "native-optional-file-changed",
  "accessible-entries-changed",
  "file-exists-changed",
  "directory-exists-changed",
  "stat-changed",
  "read-file-changed",
  "realpath-changed",
] as const;
