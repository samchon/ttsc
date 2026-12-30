import assert from "node:assert/strict";
import path from "node:path";

import type { TtscGenerationProofFailure } from "../../../../../packages/unplugin/src/core/transform/generation/TtscGenerationProofFailure";
import { compilerSnapshotFailureClassifier } from "../../../../../packages/unplugin/src/core/transform/generation/compilerSnapshotFailureClassifier";
import { createGenerationProofFailures } from "../../../../../packages/unplugin/src/core/transform/generation/createGenerationProofFailures";
import { onlyLearnedCompileFacts } from "../../../../../packages/unplugin/src/core/transform/generation/onlyLearnedCompileFacts";
import { recordGenerationProofFailure } from "../../../../../packages/unplugin/src/core/transform/generation/recordGenerationProofFailure";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies what each kind of a failed proof leaves of its attempt: the delivery
 * of a compiler snapshot, a retry that costs nothing, or neither.
 *
 * A kind that is wrongly taken for a movement delivers output that no text ever
 * produced. One that is wrongly refused compiles the project again.
 *
 * 1. Write down for each kind whether something moved, and whether the attempt
 *    only learned a fact.
 * 2. Judge a failure of that kind over an input that the compiler recorded.
 * 3. Ask whether an attempt with only this failure spends its budget.
 *
 * @evidence contracts/testing.md#behavioral-verification The judgment of a compiler snapshot and the exemption from the retry budget run on a recorded failure of each kind.
 * @evidence contracts/testing.md#independent-expectations The table is written from what each name says. Something that is missing, unavailable or in conflict proves no movement, and a changed config, variable or adopted state means other questions than the compiler answered.
 * @evidence contracts/testing.md#distinguishing-cases Every kind has a row, and one without a row does not compile. The rows hold three of the four combinations and the one kind that is both.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. No file is read and no compiler runs.
 */
export function test_each_kind_of_a_failed_proof_decides_what_the_attempt_is_worth(): void {
  const both = { learned: true, moved: true };
  const learned = { learned: true, moved: false };
  const moved = { learned: false, moved: true };
  const refused = { learned: false, moved: false };
  const expected: Record<TtscGenerationProofFailure["kind"], typeof both> = {
    "absence-proof-unavailable": refused,
    "accessible-entries-changed": moved,
    "adopted-state-changed": refused,
    "blocker-metadata-unavailable": refused,
    "case-policy-unavailable": refused,
    "changed-during-validation": moved,
    "config-state-changed": refused,
    "content-changed": moved,
    "content-proof-missing": refused,
    "dependency-changed": refused,
    "dependency-unwitnessed": learned,
    "directory-changed-during-walk": moved,
    "directory-exists-changed": moved,
    "directory-membership-changed": moved,
    "directory-metadata-unavailable": refused,
    "directory-read-failed": refused,
    "environment-changed": refused,
    "file-changed-during-read": moved,
    "file-exists-changed": moved,
    "file-read-failed": refused,
    "graph-accessible-entries-changed": moved,
    "graph-content-changed": moved,
    "graph-directory-exists-changed": moved,
    "graph-file-exists-changed": moved,
    "graph-native-directory-changed": moved,
    "graph-native-entry-changed": moved,
    "graph-native-file-changed": moved,
    "graph-native-optional-file-changed": moved,
    "graph-proof-conflict": refused,
    "graph-proof-missing": refused,
    "graph-read-file-changed": moved,
    "graph-realpath-changed": moved,
    "graph-stat-changed": moved,
    "input-content-changed": moved,
    "input-metadata-changed": moved,
    "membership-policy-learned": both,
    "native-directory-changed": moved,
    "native-entry-changed": moved,
    "native-file-changed": moved,
    "native-optional-file-changed": moved,
    "observation-unavailable": refused,
    "producer-proof-failed": refused,
    "project-membership-event": moved,
    "proof-conflict": refused,
    "proof-missing": refused,
    "read-file-changed": moved,
    "realpath-changed": moved,
    "realpath-proof-missing": refused,
    "snapshot-incomplete": refused,
    "snapshot-mismatch": moved,
    "stat-changed": moved,
  };
  const root = TestProject.tmpdir("ttsc-unplugin-proof-kinds-");
  const input = path.join(root, "input.ts");
  const judge = compilerSnapshotFailureClassifier(
    {
      type: "success",
      typescript: {},
      graph: {
        compilationSnapshot: "snapshot",
        configs: [],
        edges: {},
        globals: [],
        inputObservations: { [input]: { fileExists: true } },
      },
    },
    root,
  )!;
  const ledger = new TestFailureLedger();
  for (const [name, answer] of Object.entries(expected))
    ledger.row(name, () => {
      const failures = createGenerationProofFailures(judge);
      recordGenerationProofFailure(failures, {
        domain: "external",
        kind: name as TtscGenerationProofFailure["kind"],
        path: input,
      });
      assert.deepEqual(
        {
          learned: onlyLearnedCompileFacts(failures),
          moved: failures.snapshotCompatible,
        },
        answer,
      );
    });
  ledger.throwIfFailed("a kind of failure says something else");
}
