/**
 * Every kind of a failed proof, with what it says about its attempt.
 *
 * - `moved`: an input or the project became newer than the compile. A snapshot
 *   that the compiler took of its inputs still answers for its own delivery.
 * - `learned`: the compile named a fact that the attempt had to know before it.
 *   The next attempt knows it, so this one costs no movement.
 *
 * A kind that says neither refuses the generation. Three readers once kept
 * lists of their own, and one missed names that another module writes
 * (samchon/ttsc#3826). The names are closed, so a kind without an entry here
 * does not compile.
 *
 * The snapshot of the external inputs puts `graph-` in front of the name of a
 * moved observation, and the replay of the graph names it as it is.
 */
export const PROOF_FAILURE_KINDS = {
  // The project's own files and configs.
  "config-state-changed": [],
  "directory-changed-during-walk": ["moved"],
  "directory-membership-changed": ["moved"],
  "directory-metadata-unavailable": [],
  "directory-read-failed": [],
  "file-changed-during-read": ["moved"],
  "file-read-failed": [],
  "input-content-changed": ["moved"],
  "input-metadata-changed": ["moved"],
  "membership-policy-learned": ["moved", "learned"],
  "project-membership-event": ["moved"],
  "snapshot-incomplete": [],

  // Inputs outside the project, and a compile that another worker published.
  "adopted-state-changed": [],
  "dependency-changed": [],
  "dependency-unwitnessed": ["learned"],
  "graph-accessible-entries-changed": ["moved"],
  "graph-content-changed": ["moved"],
  "graph-directory-exists-changed": ["moved"],
  "graph-file-exists-changed": ["moved"],
  "graph-native-directory-changed": ["moved"],
  "graph-native-entry-changed": ["moved"],
  "graph-native-file-changed": ["moved"],
  "graph-native-optional-file-changed": ["moved"],
  "graph-proof-conflict": [],
  "graph-proof-missing": [],
  "graph-read-file-changed": ["moved"],
  "graph-realpath-changed": ["moved"],
  "graph-stat-changed": ["moved"],

  // The replay of the compiler's graph.
  "accessible-entries-changed": ["moved"],
  "directory-exists-changed": ["moved"],
  "file-exists-changed": ["moved"],
  "native-directory-changed": ["moved"],
  "native-entry-changed": ["moved"],
  "native-file-changed": ["moved"],
  "native-optional-file-changed": ["moved"],
  "proof-conflict": [],
  "proof-missing": [],
  "read-file-changed": ["moved"],
  "stat-changed": ["moved"],

  // The inputs of the host and its plugins; the graph shares the first two.
  "content-changed": ["moved"],
  "realpath-changed": ["moved"],
  "absence-proof-unavailable": [],
  "blocker-metadata-unavailable": [],
  "case-policy-unavailable": [],
  "changed-during-validation": ["moved"],
  "content-proof-missing": [],
  "environment-changed": [],
  "observation-unavailable": [],
  "producer-proof-failed": [],
  "realpath-proof-missing": [],
  "snapshot-mismatch": ["moved"],
} as const satisfies Record<string, readonly ("learned" | "moved")[]>;
