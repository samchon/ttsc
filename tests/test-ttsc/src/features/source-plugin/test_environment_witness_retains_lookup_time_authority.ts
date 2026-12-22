import assert from "node:assert/strict";

import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";

/**
 * Verifies ambient lookup observations cannot be overwritten by restoration.
 *
 * A final environment snapshot alone cannot qualify a shared worker's lookup
 * during an A-to-B-to-A interval. The observed value belongs to the reading.
 *
 * 1. Record a lookup-time value and compare it with every current environment, on
 *    a system that folds variable names and on one that does not.
 * 2. Record a conflicting value and then the first one again; no environment may
 *    satisfy the reading any more.
 * 3. Observe without a witness and check a record that holds nothing.
 * 4. Check two records that expect different values in one batch: one observation,
 *    two verdicts. Change the variable: the batch keeps its observation, while a
 *    fresh one, and a check without any, reverse the verdicts.
 *
 * @evidence contracts/testing.md#behavioral-verification addEnvironment and holds keep the observed value through a later change and permanently refuse conflicting repeated observations. A batch lends its observation to a second record, never its verdict.
 * @evidence contracts/testing.md#independent-expectations The table states each verdict from the variable naming rule of the system and the authored values; none is calculated from witness internals.
 * @evidence contracts/testing.md#distinguishing-cases Equal, changed, empty, absent and differently cased variables meet both naming rules, and stable readings contrast with conflicting and unwitnessed ones.
 * @evidence contracts/testing.md#execution-ownership A unit test calling the witness operations with passed environments and platforms; no process state changes and nothing starts.
 */
export function test_environment_witness_retains_lookup_time_authority(): void {
  const name = "Lookup";
  const platforms = ["win32", "linux", "darwin"] as const;
  const recorded = (...values: (string | undefined)[]): Map<string, string> => {
    const witness = new Map<string, string>();
    for (const value of values)
      PluginBuildEnvironmentWitness.addEnvironment(witness, name, value);
    return witness;
  };
  const holds = (
    witness: Map<string, string>,
    platform: NodeJS.Platform,
    env: NodeJS.ProcessEnv,
  ): boolean =>
    PluginBuildEnvironmentWitness.holds(
      witness,
      undefined,
      undefined,
      undefined,
      { env, platform },
    );

  for (const [value, env, folded, exact] of [
    ["A", { Lookup: "A" }, true, true],
    ["A", { Lookup: "B" }, false, false],
    ["A", { Lookup: "" }, false, false],
    ["A", {}, false, false],
    ["A", { LOOKUP: "A" }, true, false],
    ["", { Lookup: "" }, true, true],
    ["", {}, false, false],
    [undefined, {}, true, true],
    [undefined, { Lookup: "" }, false, false],
    [undefined, { LOOKUP: "A" }, false, true],
  ] as const)
    for (const platform of platforms)
      assert.equal(
        holds(recorded(value), platform, env),
        platform === "win32" ? folded : exact,
        `${platform}: ${JSON.stringify(value)} against ${JSON.stringify(env)}`,
      );

  for (const platform of platforms) {
    assert.equal(holds(recorded("A", "A"), platform, { Lookup: "A" }), true);
    for (const env of [{ Lookup: "A" }, { Lookup: "B" }, {}])
      assert.equal(
        holds(recorded("A", "B", "A"), platform, env),
        false,
        `${platform}: a conflicting lookup is never proved again`,
      );
  }

  PluginBuildEnvironmentWitness.addEnvironment(undefined, name, "A");
  assert.equal(holds(new Map(), "linux", {}), true);

  const env: NodeJS.ProcessEnv = { [name]: "A" };
  const conflicting = [recorded("A"), recorded("B")];
  /** Both verdicts, and how many observations they took. */
  const check = (batch?: Map<string, string>): [boolean[], number] => {
    const before = PluginBuildEnvironmentWitness.observations();
    const verdicts = conflicting.map((witness) =>
      PluginBuildEnvironmentWitness.holds(
        witness,
        undefined,
        batch,
        undefined,
        { env, platform: "linux" },
      ),
    );
    return [verdicts, PluginBuildEnvironmentWitness.observations() - before];
  };
  const batch = new Map<string, string>();
  assert.deepEqual(check(batch), [[true, false], 1]);
  assert.equal(batch.size, 1);
  env[name] = "B";
  assert.deepEqual(check(batch), [[true, false], 0], "a batch observes once");
  assert.deepEqual(check(new Map()), [[false, true], 1]);
  assert.deepEqual(check(), [[false, true], 2]);
}
