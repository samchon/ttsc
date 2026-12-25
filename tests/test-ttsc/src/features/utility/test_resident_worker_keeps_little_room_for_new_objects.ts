import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";

import { startResidentWorker } from "../../../../../packages/ttsc/src/internal/startResidentWorker";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that a lasting thread of a watch keeps little memory for new objects
 * after work that let many of them survive.
 *
 * V8 doubles that space up to 32 MiB while a build runs, and a resting thread
 * never returned it (samchon/ttsc#2895).
 *
 * 1. Start a thread that creates 400,000 small objects and always holds the last
 *    100,000 of them.
 * 2. Require its options and its entry to be the caller's.
 * 3. Require the space V8 then has for new objects to be at most 4 MiB.
 *
 * @evidence contracts/testing.md#behavioral-verification The production function starts a real thread, and V8 itself tells the size of the space after the work.
 * @evidence contracts/testing.md#independent-expectations The 4 MiB lie between the 2 MiB of the two halves and the 16 MiB or more that the same work takes without a bound.
 * @evidence contracts/testing.md#distinguishing-cases The held objects make V8 grow the space, which short-lived ones alone would not.
 * @evidence contracts/testing.md#execution-ownership The unit starts one thread, no process, and removes its folder.
 */
export async function test_resident_worker_keeps_little_room_for_new_objects(): Promise<void> {
  const root = TestProject.tmpdir("ttsc-resident-worker-");
  try {
    const entry = path.join(root, "work.cjs");
    fs.writeFileSync(
      entry,
      `const { parentPort, workerData } = require("node:worker_threads");
const held = new Array(100_000);
for (let index = 0; index < 400_000; ++index)
  held[index % held.length] = { index, text: [index] };
const { space_size } = require("node:v8")
  .getHeapSpaceStatistics()
  .find(({ space_name }) => space_name === "new_space");
parentPort.postMessage({ data: workerData, held: held.length, size: space_size });
`,
      "utf8",
    );
    const worker = startResidentWorker(entry, { workerData: "given" });
    const ended = once(worker, "exit");
    const [answer] = (await once(worker, "message")) as [
      { data: string; held: number; size: number },
    ];
    await ended;
    assert.deepEqual([answer.data, answer.held], ["given", 100_000]);
    assert.ok(
      answer.size <= 4 * 2 ** 20,
      `the space for new objects takes ${answer.size} bytes`,
    );
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
}
