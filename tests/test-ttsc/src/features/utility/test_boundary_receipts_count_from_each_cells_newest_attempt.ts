import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/**
 * Verifies the receipt gate reads each boundary cell from the newest attempt
 * that ran it.
 *
 * "Re-run failed jobs" repeats only failed cells, so requiring the current
 * attempt from every cell could never turn such a run green.
 *
 * 1. Lay out the artifacts of a second attempt that repeated one of two cells.
 * 2. Require the second attempt for that cell and the first for the other.
 * 3. Refuse an artifact of an attempt that has not run yet.
 *
 * @evidence contracts/testing.md#behavioral-verification The script the workflow runs reads real folders named as the download step names them, and the case reads its output and exit code.
 * @evidence contracts/testing.md#independent-expectations Literal attempts per cell state which folder each cell left last.
 * @evidence contracts/testing.md#distinguishing-cases A repeated cell, a cell of the first attempt only, a cell whose name extends another's and a later attempt are told apart. A cell without receipts has no entry, which the workflow step rejects.
 * @evidence contracts/testing.md#execution-ownership The case runs one Node script twice on folders it owns and starts no compiler.
 */
export function test_boundary_receipts_count_from_each_cells_newest_attempt(): void {
  const root = TestProject.tmpdir("ttsc-boundary-attempts-");
  for (const name of [
    "linux-x64-1",
    "linux-x64-typescript-7.1-1",
    "linux-x64-2",
  ])
    fs.mkdirSync(path.join(root, `boundary-observations-${name}`));
  const select = (attempt: string) => {
    const result = spawnSync(
      process.execPath,
      [
        path.join(
          TestProject.WORKSPACE_ROOT,
          ".github/workflows/scripts/select-boundary-attempts.mjs",
        ),
        root,
        attempt,
      ],
      { encoding: "utf8", windowsHide: true },
    );
    assert.ifError(result.error);
    return result;
  };
  const current = select("2");
  assert.equal(current.status, 0, current.stderr);
  assert.deepEqual(JSON.parse(current.stdout), {
    "linux-x64": 2,
    "linux-x64-typescript-7.1": 1,
  });
  const early = select("1");
  assert.equal(early.status, 1, early.stdout);
  assert.match(early.stderr, /linux-x64-2 is newer than attempt 1/);
}
