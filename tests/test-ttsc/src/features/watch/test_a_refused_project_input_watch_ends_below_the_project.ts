import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createProjectInputPathIdentityContext } from "../../../../../packages/ttsc/src/internal/pathIdentity/createProjectInputPathIdentityContext";
import { projectInputAvailableWatchDirectory } from "../../../../../packages/ttsc/src/launcher/internal/watch/projectInputAvailableWatchDirectory";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a project input whose watch failed is heard from the nearest folder
 * above it, and never from one that holds the whole project.
 *
 * A watch over a folder above the project would take the place of the project's
 * own one and hear every file beside it.
 *
 * 1. Refuse the folders of an input beside the project one after another: the next
 *    existing folder above serves, until only one that holds the project is
 *    left.
 * 2. Refuse the project itself, and an input inside it.
 * 3. Ask without a project: the walk ends at the root of the volume, and one that
 *    is refused too leaves nothing.
 *
 * @evidence contracts/testing.md#behavioral-verification The production selector answers over real folders.
 * @evidence contracts/testing.md#independent-expectations The test lays out the folders, so it knows the next one above each input.
 * @evidence contracts/testing.md#distinguishing-cases A folder that is missing in between, an input beside the project and one inside it, and a walk with and without a project have different answers.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over test-owned folders; no watcher starts.
 */
export function test_a_refused_project_input_watch_ends_below_the_project(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-refused-input-watch-"),
  );
  const project = path.join(root, "app");
  const inside = path.join(project, "rules");
  const beside = path.join(root, "shared");
  const deep = path.join(beside, "rules");
  for (const directory of [inside, deep])
    fs.mkdirSync(directory, { recursive: true });
  const identities = createProjectInputPathIdentityContext();
  const select = (
    location: string,
    refused: readonly string[],
    owner?: string,
  ): string | undefined =>
    projectInputAvailableWatchDirectory(
      location,
      new Set(refused.map((directory) => identities.resolve(directory).key)),
      identities,
      owner,
    );

  // 1.
  assert.equal(select(deep, [], project), deep);
  assert.equal(select(deep, [deep], project), beside);
  assert.equal(select(deep, [deep, beside], project), undefined);
  const missing = path.join(beside, "gone", "rules");
  assert.equal(select(missing, [missing], project), beside);

  // 2.
  assert.equal(select(inside, [inside], project), project);
  assert.equal(select(inside, [inside, project], project), undefined);
  assert.equal(select(root, [], project), undefined);

  // 3.
  assert.equal(select(deep, [deep]), beside);
  assert.equal(select(deep, [deep, beside]), root);
  const volume = path.parse(root).root;
  const above: string[] = [];
  for (let step = deep; ; step = path.dirname(step)) {
    above.push(step);
    if (step === volume) break;
  }
  assert.equal(select(deep, above.slice(0, -1)), volume);
  assert.equal(select(deep, above), undefined);
}
