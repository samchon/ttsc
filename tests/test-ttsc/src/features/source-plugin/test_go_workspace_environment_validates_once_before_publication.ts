import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { GoWorkspaceEnvironment } from "../../../../../packages/ttsc/src/plugin/internal/source/GoWorkspaceEnvironment";
import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies publication validates the entire workspace once before retaining
 * only external inputs.
 *
 * 1. Observe a workspace, its two generated selectors and one SDK file.
 * 2. Count native observations without a store and with a store.
 * 3. Change a selector and try to publish again. Only the original answer
 *    should survive, until the SDK file changes too.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls remember and recall over an owned store and counts native observations at the publication boundary.
 * @evidence contracts/testing.md#independent-expectations Three disposable inputs and one external file require four checks and one persisted observation.
 * @evidence contracts/testing.md#distinguishing-cases No store, unchanged inputs, a moved selector and a moved external file have distinct costs or outcomes.
 * @evidence contracts/testing.md#execution-ownership The unit authors files and observations in a temporary directory without running Go.
 */
export function test_go_workspace_environment_validates_once_before_publication(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-go-save-"));
  const dir = path.join(root, "workspace");
  const sdk = path.join(root, "VERSION");
  const work = path.join(dir, "go.work");
  TestProject.writeFiles(root, {
    VERSION: "v1",
    "workspace/go.mod": "module sample",
    "workspace/go.work": "use .",
  });
  const store = PluginContentIdentities.open({
    projectRoot: root,
    cacheDir: path.join(root, "cache"),
    env: {},
  });
  assert.ok(store);
  const witness = new Map<string, string>();
  PluginBuildEnvironmentWitness.addDirectoryIdentity(witness, dir);
  for (const file of [path.join(dir, "go.mod"), work, sdk])
    PluginBuildEnvironmentWitness.add(witness, file);
  const save = (
    target: PluginContentIdentities.Store | undefined,
    id: string,
  ) => {
    const start = PluginBuildEnvironmentWitness.observations();
    GoWorkspaceEnvironment.remember(target, id, dir, {
      local: true,
      qualified: true,
      replayable: true,
      value: "answer",
      witness,
    });
    return PluginBuildEnvironmentWitness.observations() - start;
  };
  const counts = [save(undefined, "none"), save(store, "original")];
  assert.equal(witness.size, 4);
  fs.appendFileSync(work, "\nuse ./other");
  save(store, "stale");
  assert.equal(GoWorkspaceEnvironment.recall(store, "stale"), undefined);
  const kept = GoWorkspaceEnvironment.recall(store, "original");
  assert.equal(kept?.value, "answer");
  assert.deepEqual([...kept!.witness.keys()], [sdk]);
  fs.writeFileSync(sdk, "new version");
  assert.equal(GoWorkspaceEnvironment.recall(store, "original"), undefined);
  assert.deepEqual(counts, [0, 4], "workspace publication observation counts");
}
