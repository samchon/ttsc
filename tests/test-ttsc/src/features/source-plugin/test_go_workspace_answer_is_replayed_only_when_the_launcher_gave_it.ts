import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { GoWorkspaceEnvironment } from "../../../../../packages/ttsc/src/plugin/internal/source/GoWorkspaceEnvironment";
import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { readPluginBuildEnvironment } from "../../../../../packages/ttsc/src/plugin/internal/source/readPluginBuildEnvironment";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";

/**
 * Verifies the environment of a generated workspace is replayed only when the
 * launcher itself answered there.
 *
 * An overlay can require a toolchain the plugin's own module never selects, so
 * the generated workspace is asked again. Replaying that answer, or skipping
 * the question, is safe only without delegation; otherwise the binary would be
 * keyed on a toolchain that did not build it.
 *
 * 1. Decide from the settings and from the first answer whether to ask at all.
 * 2. Remember a local answer, delete the workspace and recall it.
 * 3. Observe a delegated answer: it refines the binary key and is not remembered.
 * 4. Replace a compiler while no clock can date it.
 * 5. Edit the workspace between its answer and the attempt to remember it.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls GoWorkspaceEnvironment.canUseOrigin, observe, binaryKey, remember and recall over a workspace on disk and a real record store.
 * @evidence contracts/testing.md#independent-expectations Each verdict is a literal; the origin key is an authored string that a binary key either repeats or must not.
 * @evidence contracts/testing.md#distinguishing-cases Local against automatic selection, an absolute against a relative GOENV, an answered against a failed query, a local against a delegated workspace, a qualified against an unqualified key, and equal against changed compiler bytes.
 * @evidence contracts/testing.md#execution-ownership A unit that starts no process: `AuthoredGoTool` answers for Go. It passes the variables in.
 */
export function test_go_workspace_answer_is_replayed_only_when_the_launcher_gave_it(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-go-workspace-answer-"),
  );
  const workspace = path.join(root, "workspace");
  const go = new AuthoredGoTool(path.join(root, "sdk"));
  const other = path.join(root, "other");
  AuthoredGoTool.install(other);
  fs.mkdirSync(workspace);
  fs.writeFileSync(path.join(workspace, "go.mod"), "module example.com/m\n");
  fs.writeFileSync(path.join(workspace, "go.work"), "go 1.27\n\nuse .\n");
  AuthoredGoTool.settle();
  const env: NodeJS.ProcessEnv = { GOENV: "off" };
  const local = { ...env, GOTOOLCHAIN: "local" };
  const identities = PluginContentIdentities.open({
    projectRoot: root,
    cacheDir: path.join(root, "cache"),
    env,
  });
  assert.ok(identities);
  const observe = (
    variables = env,
    store: PluginContentIdentities.Store = identities,
  ) =>
    go.run(() =>
      GoWorkspaceEnvironment.observe({
        directory: workspace,
        env: variables,
        goBinary: go.binary,
        identities: store,
        projectRoot: root,
      }),
    );
  const key = (observed: ReturnType<typeof observe>, source: string) =>
    GoWorkspaceEnvironment.binaryKey(
      "origin",
      source,
      observed.value,
      observed.qualified,
    );

  // 1. A failed query leaves inputs that hold and an answer that proves nothing.
  const answered = observe();
  assert.equal(answered.local, true);
  assert.equal(answered.qualified, true);
  for (const [variables, expected] of [
    [local, true],
    [env, false],
    [{ ...local, GOENV: "settings" }, false],
  ] as const)
    assert.equal(
      GoWorkspaceEnvironment.canUseOrigin(variables, answered.witness),
      expected,
    );
  const failed: PluginBuildEnvironmentWitness.Record = new Map();
  go.reply = () => ({ status: 1, stderr: "go: failed\n" });
  go.run(() =>
    readPluginBuildEnvironment(go.binary, workspace, local, failed, identities),
  );
  go.reply = () => undefined;
  assert.equal(PluginBuildEnvironmentWitness.holds(failed), true);
  assert.equal(GoWorkspaceEnvironment.canUseOrigin(local, failed), false);

  // 2. The scratch workspace is gone when a later launch recalls its answer.
  assert.equal(key(answered, answered.value), "origin");
  assert.notEqual(
    key({ ...answered, qualified: false }, answered.value),
    "origin",
    "an unproved answer belongs to one build",
  );
  assert.equal(GoWorkspaceEnvironment.recall(identities, "local"), undefined);
  GoWorkspaceEnvironment.remember(identities, "local", workspace, answered);
  // Another workspace gives a relative GOENV another settings file.
  const relative = observe({ ...local, GOENV: "settings" });
  assert.equal(relative.local, true);
  assert.equal(relative.qualified, true);
  for (const [name, observed] of [
    ["relative", relative],
    ["unproved", { ...answered, qualified: false }],
  ] as const) {
    GoWorkspaceEnvironment.remember(identities, name, workspace, observed);
    assert.equal(GoWorkspaceEnvironment.recall(identities, name), undefined);
  }

  // 3. A delegated answer is another environment, and only for this build.
  go.defaults.GOROOT = other;
  go.defaults.GOVERSION = "go1.28.0";
  const delegated = observe();
  assert.equal(delegated.local, false);
  assert.equal(delegated.qualified, true);
  assert.notEqual(delegated.value, answered.value);
  assert.notEqual(key(delegated, answered.value), "origin");
  GoWorkspaceEnvironment.remember(identities, "moved", workspace, delegated);
  assert.equal(GoWorkspaceEnvironment.recall(identities, "moved"), undefined);

  // 4. Without a reference of the device's clock the bytes decide.
  go.defaults.GOROOT = go.sdk;
  go.defaults.GOVERSION = "go1.27.0";
  const compiler = path.join(root, "compiler");
  go.defaults.CC = `"${compiler}"`;
  const values = ["a", "a", "b"].map((bytes) => {
    fs.writeFileSync(compiler, bytes);
    const observed = observe(env, { ...identities, references: new Map() });
    assert.equal(observed.qualified, true);
    return observed.value;
  });
  assert.equal(values[1], values[0]);
  assert.notEqual(values[2], values[0]);

  // 5. A workspace edited after its answer is not the one that was asked.
  fs.appendFileSync(path.join(workspace, "go.mod"), "\ngo 1.28\n");
  GoWorkspaceEnvironment.remember(identities, "edited", workspace, answered);
  assert.equal(GoWorkspaceEnvironment.recall(identities, "edited"), undefined);
  fs.rmSync(workspace, { recursive: true });
  assert.equal(
    GoWorkspaceEnvironment.recall(identities, "local")?.value,
    answered.value,
  );
}
