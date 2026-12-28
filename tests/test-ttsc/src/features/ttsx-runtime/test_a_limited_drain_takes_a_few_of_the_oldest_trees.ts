import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeTrash } from "../../../../../packages/ttsc/src/internal/RuntimeTrash";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a drain that ends at a limit deletes a few of the oldest trees, and
 * none once the trash is within the limit.
 *
 * Programs that end at once never leave a drain the time to finish, so the
 * trash grew with each run. The end of a run now takes some trees itself, and a
 * full trash must not hold it for long (samchon/ttsc#2863).
 *
 * 1. Fill the trash with eight trees, and end three drains at a limit of two.
 * 2. End a drain at once while its end at a limit of zero is under way.
 *
 * @evidence contracts/testing.md#behavioral-verification The production drain deletes real trees, and the trash is listed after each end.
 * @evidence contracts/testing.md#independent-expectations The names carry the times of retirement, so the oldest come first in them. Four trees go at one end, then the two that are still over the limit.
 * @evidence contracts/testing.md#distinguishing-cases A trash far over its limit, slightly over it and within it, and an end without a limit.
 * @evidence contracts/testing.md#execution-ownership A unit over one private folder. No process starts.
 */
export async function test_a_limited_drain_takes_a_few_of_the_oldest_trees(): Promise<void> {
  const runs = TestProject.tmpdir("ttsx-trash-limit-");
  const trash = path.join(runs, RuntimeTrash.DIRNAME);
  const trees = Array.from({ length: 8 }, (_, index) => `${10 + index}-1-tree`);
  for (const name of trees) {
    fs.mkdirSync(path.join(trash, name), { recursive: true });
    fs.writeFileSync(path.join(trash, name, "a.js"), "output");
  }

  // 1.
  for (const left of [trees.slice(4), trees.slice(6), trees.slice(6)]) {
    await RuntimeTrash.drain(runs)(2);
    assert.deepEqual(fs.readdirSync(trash).sort(), left);
  }

  // 2. The end of the caller itself waits for no limit.
  const stop = RuntimeTrash.drain(runs);
  void stop(0);
  await stop();
  assert.deepEqual(fs.readdirSync(trash).sort(), trees.slice(6));
}
