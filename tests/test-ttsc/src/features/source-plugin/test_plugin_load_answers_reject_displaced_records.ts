import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { PluginLoadAnswers } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginLoadAnswers";
import { SourceBuildCacheLayout } from "../../../../../packages/ttsc/src/plugin/internal/source/SourceBuildCacheLayout";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies an intact plugin answer belongs only to its original input.
 *
 * 1. Write two answers of one kind and confirm both hits.
 * 2. Exchange the files without changing their contents and require two misses.
 * 3. Repair one input and check the other is still a miss.
 *
 * @evidence contracts/testing.md#behavioral-verification Reads and writes through the answer store while moving entire files in its directory.
 * @evidence contracts/testing.md#independent-expectations Literal input and result pairs define the expected hits without computing a cache key.
 * @evidence contracts/testing.md#distinguishing-cases Both displaced files are valid records of the expected kind and version. Repair restores just one.
 * @evidence contracts/testing.md#execution-ownership The unit owns a temporary store and starts no processes.
 */
export function test_plugin_load_answers_reject_displaced_records(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-displaced-"));
  const store = PluginContentIdentities.open({
    projectRoot: root,
    cacheDir: path.join(root, "cache"),
    env: {},
  });
  assert.ok(store);
  const read = () => [
    PluginLoadAnswers.read(store, "unit", "a"),
    PluginLoadAnswers.read(store, "unit", "b"),
  ];
  PluginLoadAnswers.write(store, "unit", "a", "one");
  PluginLoadAnswers.write(store, "unit", "b", "two");
  assert.deepEqual(read(), ["one", "two"]);

  const dir = path.join(
    store.root,
    SourceBuildCacheLayout.ANSWER_CACHE_DIRNAME,
  );
  const files = fs.readdirSync(dir).map((name) => path.join(dir, name));
  assert.equal(files.length, 2);
  const first = fs.readFileSync(files[0]!);
  fs.copyFileSync(files[1]!, files[0]!);
  fs.writeFileSync(files[1]!, first);
  assert.deepEqual(read(), [undefined, undefined], "displaced plugin answers");

  PluginLoadAnswers.write(store, "unit", "b", "two");
  assert.deepEqual(read(), [undefined, "two"]);
}
