import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { GoWorkspaceEnvironment } from "../../../../../packages/ttsc/src/plugin/internal/source/GoWorkspaceEnvironment";
import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { WitnessedLoadAnswers } from "../../../../../packages/ttsc/src/plugin/internal/source/WitnessedLoadAnswers";
import { goToolVariables } from "../../../../../packages/ttsc/src/plugin/internal/source/goToolVariables";
import { readPluginBuildEnvironment } from "../../../../../packages/ttsc/src/plugin/internal/source/readPluginBuildEnvironment";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";

/**
 * Verifies an SDK read failure cannot qualify a fallback digest (#3247).
 *
 * 1. Let Go name the SDK. Fail a content read while metadata stays unchanged.
 * 2. Try to publish that answer and replay records from before the repair.
 * 3. Read all bytes and check that both environment stores recover.
 *
 * @evidence contracts/testing.md#behavioral-verification GoWorkspaceEnvironment observes the selected SDK through a supplied byte reader. Both stores attempt to replay real records.
 * @evidence contracts/testing.md#independent-expectations Only the second observation reads the required file. The incomplete digest and older records cannot supply that missing input.
 * @evidence contracts/testing.md#distinguishing-cases A successful local settings query with unchanged metadata is insufficient after a byte failure. The next complete digest must qualify without a metadata change.
 * @evidence contracts/testing.md#execution-ownership The unit uses a temporary SDK and record store. AuthoredGoTool supplies the settings without launching Go.
 */
export function test_plugin_environment_rejects_partial_sdk_reads(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-partial-sdk-"),
  );
  const directory = path.join(root, "workspace");
  fs.mkdirSync(directory);
  const go = new AuthoredGoTool(path.join(root, "sdk"));
  const input = path.join(go.sdk, "src", "runtime", "unit.go");
  fs.writeFileSync(input, "package runtime\n");
  AuthoredGoTool.settle();
  const env = { GOENV: "off", GOTOOLCHAIN: "local" };
  const identities = PluginContentIdentities.open({
    projectRoot: root,
    cacheDir: path.join(root, "cache"),
    env,
  });
  assert.ok(identities);
  let attempts = 0;
  const observe = () =>
    go.run(() =>
      GoWorkspaceEnvironment.observe({
        directory,
        env,
        goBinary: go.binary,
        identities,
        projectRoot: root,
        filesystem: {
          readFile(file) {
            if (file === input && ++attempts === 1)
              throw new Error("unavailable SDK input");
            return fs.readFileSync(file);
          },
        },
      }),
    );
  const failed = observe();
  assert.equal(attempts, 1);
  assert.ok(PluginBuildEnvironmentWitness.holds(failed.witness));
  assert.equal(failed.qualified, false, "qualified a partial SDK reading");
  assert.equal(failed.replayable, false);
  assert.equal(GoWorkspaceEnvironment.canUseOrigin(env, failed.witness), false);
  const key = "workspace";
  const recall = () => GoWorkspaceEnvironment.recall(identities, key)?.value;
  GoWorkspaceEnvironment.remember(identities, key, directory, failed);
  assert.equal(recall(), undefined);

  // Earlier readers saved the metadata without marking the failed read.
  const old = new Map<string, string>();
  PluginBuildEnvironmentWitness.add(old, input);
  WitnessedLoadAnswers.write(
    identities,
    "go-workspace-environment-v6",
    key,
    failed.value,
    old,
  );
  assert.equal(recall(), undefined);
  WitnessedLoadAnswers.write(
    identities,
    "plugin-build-environment",
    [10, go.binary, directory, null, goToolVariables(env)],
    failed.value,
    old,
  );
  const complete = observe();
  assert.equal(attempts, 2);
  assert.ok(complete.qualified && complete.replayable);
  assert.notEqual(complete.value, failed.value);
  GoWorkspaceEnvironment.remember(identities, key, directory, complete);
  assert.equal(recall(), complete.value);
  const read = () =>
    go.record(() =>
      readPluginBuildEnvironment(
        go.binary,
        directory,
        env,
        new Map(),
        identities,
      ),
    );
  const fresh = read();
  assert.ok(fresh.commands.includes("env"));
  assert.equal(fresh.value, complete.value);
  assert.deepEqual(read(), { commands: [], value: complete.value });
}
