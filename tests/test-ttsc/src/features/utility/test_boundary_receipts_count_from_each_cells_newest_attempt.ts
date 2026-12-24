import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Verifies the receipt gate reads each boundary cell from the newest attempt
 * that ran it.
 *
 * "Re-run failed jobs" repeats only failed cells, so requiring the current
 * attempt from every cell could never turn such a run green.
 *
 * 1. Name the artifacts of a second attempt that repeated one of two cells.
 * 2. Require the second attempt for that cell and the first for the other.
 * 3. Refuse an artifact of an attempt that has not run yet, and one without an
 *    attempt.
 *
 * @evidence contracts/testing.md#behavioral-verification The function the workflow's script prints from receives names as the download step gives them.
 * @evidence contracts/testing.md#independent-expectations Literal attempts per cell state which folder each cell left last.
 * @evidence contracts/testing.md#distinguishing-cases A repeated cell, a cell of the first attempt only, a cell whose name extends another's and a later attempt are told apart. A cell without receipts has no entry, which the workflow step rejects.
 * @evidence contracts/testing.md#execution-ownership An in-process unit over names; the workflow itself runs the script.
 */
export async function test_boundary_receipts_count_from_each_cells_newest_attempt(): Promise<void> {
  const { selectBoundaryAttempts } = (await import(
    pathToFileURL(
      path.join(
        TestProject.WORKSPACE_ROOT,
        ".github/workflows/scripts/select-boundary-attempts.mjs",
      ),
    ).href
  )) as {
    selectBoundaryAttempts: (
      artifacts: readonly string[],
      current: number,
    ) => Record<string, number>;
  };
  const artifacts = [
    "boundary-observations-linux-x64-1",
    "boundary-observations-linux-x64-2",
    "boundary-observations-linux-x64-typescript-7.1-1",
  ];
  assert.deepEqual(selectBoundaryAttempts(artifacts, 2), {
    "linux-x64": 2,
    "linux-x64-typescript-7.1": 1,
  });
  assert.throws(
    () => selectBoundaryAttempts(artifacts, 1),
    /linux-x64-2 is newer than attempt 1/,
  );
  assert.throws(
    () => selectBoundaryAttempts(["boundary-observations-linux-x64"], 1),
    /Unexpected artifact boundary-observations-linux-x64$/,
  );
}
