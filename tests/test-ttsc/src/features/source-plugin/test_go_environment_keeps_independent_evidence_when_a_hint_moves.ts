import assert from "node:assert/strict";
import path from "node:path";

import { GoEnvironmentReading } from "../../../../../packages/ttsc/src/plugin/internal/source/GoEnvironmentReading";
import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";

/**
 * Verifies a corrected settings hint cannot erase a launcher's own observation.
 *
 * 1. Have the tool name the launcher as its settings file once.
 * 2. Record a fresh reading that corrects the hint and reuse that answer.
 * 3. Replace the launcher and require another reading.
 *
 * @evidence contracts/testing.md#behavioral-verification Observes the files returned with a recorded reading and the commands after replacing one of them.
 * @evidence contracts/testing.md#independent-expectations The launcher and real settings file have distinct authored paths. Both must survive the correction.
 * @evidence contracts/testing.md#distinguishing-cases The same record answers before the replacement and loses authority afterwards.
 * @evidence contracts/testing.md#execution-ownership AuthoredGoTool supplies the replies in process. The unit owns its temporary SDK and store.
 */
export function test_go_environment_keeps_independent_evidence_when_a_hint_moves(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-go-hint-"));
  const go = new AuthoredGoTool(path.join(root, "sdk"));
  const env = {
    APPDATA: root,
    GOTOOLCHAIN: "local",
    HOME: root,
    XDG_CONFIG_HOME: root,
  };
  const store = PluginContentIdentities.open({
    projectRoot: root,
    cacheDir: path.join(root, "cache"),
    env,
  });
  assert.ok(store);
  go.reply = (query) => ({
    stdout: JSON.stringify({
      ...JSON.parse(go.answer(query).stdout as string),
      GOENV: go.binary,
    }),
  });
  go.run(() =>
    GoEnvironmentReading.read(go.binary, root, env, [], undefined),
  );
  go.reply = () => undefined;
  const read = () => {
    const witness: PluginBuildEnvironmentWitness.Record = new Map();
    const { commands, value } = go.record(() =>
      GoEnvironmentReading.recorded(
        go.binary,
        root,
        env,
        ["GOFLAGS"],
        witness,
        store,
      ),
    );
    assert.equal(value?.GOENV, AuthoredGoTool.settings({ cwd: root, env }).file);
    return { commands, witness };
  };
  const first = read();
  assert.deepEqual(first.commands, ["env", "env"]);
  assert.ok(first.witness.has(AuthoredGoTool.settings({ cwd: root, env }).file));
  assert.ok(first.witness.has(go.binary), "hint erased launcher evidence");
  assert.deepEqual(read().commands, []);
  AuthoredGoTool.install(go.sdk, "replacement executable");
  assert.deepEqual(read().commands, ["env"]);
}
