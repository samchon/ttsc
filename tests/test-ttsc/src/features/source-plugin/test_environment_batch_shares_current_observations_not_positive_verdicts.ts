import assert from "node:assert/strict";

import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";

/**
 * Verifies shared native observations compare each witness independently.
 *
 * A synchronous batch can share lookup work, but different expected states
 * cannot borrow a sibling's positive verdict or retain it after mutation.
 *
 * 1. Record two conflicting expected values of one variable.
 * 2. Check both in one batch: one current observation, two independent verdicts.
 * 3. Change the variable; the old batch keeps its observation, and a fresh batch
 *    or a check without one reverses the verdicts.
 *
 * @evidence contracts/testing.md#behavioral-verification The witness check shares one current observation across two conflicting records, accepts A and refuses B, and observes again only for a fresh batch or a check without one.
 * @evidence contracts/testing.md#independent-expectations Authored literal values decide each verdict, and the observation counts follow from one variable per batch.
 * @evidence contracts/testing.md#distinguishing-cases Equal and conflicting expectations in one batch contrast with a changed value inside the same batch, in another batch and without a batch.
 * @evidence contracts/testing.md#execution-ownership A direct unit call with a passed environment; no process state changes and nothing starts.
 */
export function test_environment_batch_shares_current_observations_not_positive_verdicts(): void {
  const name = "BATCH";
  const env: NodeJS.ProcessEnv = { [name]: "A" };
  const a = new Map<string, string>();
  const b = new Map<string, string>();
  PluginBuildEnvironmentWitness.addEnvironment(a, name, "A");
  PluginBuildEnvironmentWitness.addEnvironment(b, name, "B");
  /** Both verdicts, and how many observations they took. */
  const check = (batch?: Map<string, string>): [boolean, boolean, number] => {
    const before = PluginBuildEnvironmentWitness.observations();
    const verdicts = [a, b].map((witness) =>
      PluginBuildEnvironmentWitness.holds(
        witness,
        undefined,
        batch,
        undefined,
        { env, platform: "linux" },
      ),
    );
    return [
      verdicts[0]!,
      verdicts[1]!,
      PluginBuildEnvironmentWitness.observations() - before,
    ];
  };

  const first = new Map<string, string>();
  assert.deepEqual(check(first), [true, false, 1]);
  assert.equal(first.size, 1);
  env[name] = "B";
  assert.deepEqual(check(first), [true, false, 0], "a batch observes once");
  assert.deepEqual(check(new Map()), [false, true, 1]);
  assert.deepEqual(check(), [false, true, 2]);
}
