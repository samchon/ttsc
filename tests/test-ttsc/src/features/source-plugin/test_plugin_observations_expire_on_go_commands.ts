import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { WitnessedLoadAnswers } from "../../../../../packages/ttsc/src/plugin/internal/source/WitnessedLoadAnswers";
import { spawnGoTool } from "../../../../../packages/ttsc/src/plugin/internal/source/spawnGoTool";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";

/**
 * Verifies that Go can change an input between checks in one loop (#3242).
 *
 * 1. Check two stored answers in two batches that share a settings file.
 * 2. Change the file during a failed Go command and check both batches again.
 * 3. Record a fresh answer and repeat after a successful command.
 *
 * @evidence contracts/testing.md#behavioral-verification The native launch owner runs inside the authored command scope. Stored answers are checked with the original observation maps across both commands.
 * @evidence contracts/testing.md#independent-expectations Each batch needs one observation per command interval for a single settings file. Appending bytes invalidates both previous answers.
 * @evidence contracts/testing.md#distinguishing-cases Reusing the original metadata would accept a stale answer. Clearing on every call repeats the observation. Clearing only the first batch leaves the second stale.
 * @evidence contracts/testing.md#execution-ownership The unit owns a temporary project. AuthoredGoTool answers both commands without starting a process.
 */
export function test_plugin_observations_expire_on_go_commands(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-go-batch-"));
  const file = path.join(root, "settings");
  fs.writeFileSync(file, "first");
  const go = new AuthoredGoTool(path.join(root, "sdk"));
  const store = PluginContentIdentities.open({
    projectRoot: root,
    cacheDir: path.join(root, "cache"),
    env: {},
  });
  assert.ok(store);
  const save = (version: string) => {
    const witness = new Map<string, string>();
    PluginBuildEnvironmentWitness.add(witness, file);
    for (const key of ["one", "two"])
      WitnessedLoadAnswers.write(store, "unit", key, version, witness);
  };
  const batches = [new Map<string, string>(), new Map<string, string>()];
  const check = (value: string | undefined, expected: number) => {
    for (const batch of batches) {
      const before = PluginBuildEnvironmentWitness.observations();
      for (const key of ["one", "two"]) {
        const answer = WitnessedLoadAnswers.read(
          store,
          "unit",
          key,
          (x): x is string => typeof x === "string",
          batch,
        );
        assert.equal(
          answer?.value,
          value,
          "accepted a pre-command observation",
        );
      }
      assert.equal(
        PluginBuildEnvironmentWitness.observations() - before,
        expected,
      );
    }
  };
  save("original");
  check("original", 1);
  for (const status of [1, 0]) {
    go.reply = () => {
      fs.appendFileSync(file, "!");
      return { status };
    };
    const result = go.run(() =>
      spawnGoTool(go.binary, ["env"], { cwd: root, encoding: "utf8" }),
    );
    assert.equal(result.status, status);
    check(undefined, 1);
    const version = fs.readFileSync(file, "utf8");
    save(version);
    check(version, 0);
  }
}
