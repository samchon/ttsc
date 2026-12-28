import assert from "node:assert/strict";

import { EnvironmentInputDigests } from "../../../../../packages/ttsc/src/compiler/internal/input/EnvironmentInputDigests";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { environmentDigest } from "../../../../utils/src/internal/environmentDigest";

/**
 * Verifies the digests of environment reads hold exactly where their values
 * would, and that only complete digests pass for a stored form.
 *
 * Every store on disk keeps this form (samchon/ttsc#3916). A digest that joined
 * two values would serve the output of the other one, and a plain value taken
 * for a digest would stay on the disk.
 *
 * 1. Digest three reads and compare the map with one spelled by the test.
 * 2. Restore it from an environment that holds, then from others that differ in
 *    one variable each.
 * 3. Ask for names under another case, for inherited names and through a function.
 * 4. Check each wrong shape of a stored map.
 *
 * @evidence contracts/testing.md#behavioral-verification The production functions convert, check and restore literal maps.
 * @evidence contracts/testing.md#independent-expectations `environmentDigest` spells the digest without product code, and each environment is a literal beside its answer.
 * @evidence contracts/testing.md#distinguishing-cases An unset variable, an empty one and one with the text null are three reads. The name `__proto__` is an entry, and `constructor` is unset although every object inherits it. Only Windows joins names that differ in case.
 * @evidence contracts/testing.md#execution-ownership A synchronous unit over literals. It reads no variable of the process.
 */
export function test_environment_input_digests_decide_reuse_like_their_values(): void {
  const ledger = new TestFailureLedger();
  const map = <T>(...entries: [string, T][]): Record<string, T> =>
    Object.fromEntries(entries);
  const values = map<string | null>(
    ["MODE", "production"],
    ["EMPTY", ""],
    ["UNSET", null],
    ["constructor", null],
    ["__proto__", "literal"],
  );
  const digests = EnvironmentInputDigests.of(values);
  ledger.row("the stored form", () => {
    assert.deepEqual(
      Object.entries(digests),
      Object.entries(values).map(([name, value]) => [
        name,
        environmentDigest(value),
      ]),
    );
    assert.equal(
      new Set(
        [null, "", "null", "production"].map(EnvironmentInputDigests.digest),
      ).size,
      4,
    );
    assert.equal(EnvironmentInputDigests.is(digests), true);
    assert.equal(EnvironmentInputDigests.is({}), true);
    assert.deepEqual(EnvironmentInputDigests.of({}), {});
  });

  const environment = map(
    ["MODE", "production"],
    ["EMPTY", ""],
    ["__proto__", "literal"],
    ["OTHER", "unread"],
  );
  ledger.row("an environment that holds", () => {
    const restored = EnvironmentInputDigests.restore(digests, environment);
    assert.deepEqual(Object.entries(restored!), Object.entries(values));
    assert.deepEqual(EnvironmentInputDigests.restore({}, environment), {});
  });
  const without = (name: string): Record<string, string> =>
    map(...Object.entries(environment).filter(([key]) => key !== name));
  for (const [name, changed] of [
    ["another value", { ...without("MODE"), MODE: "development" }],
    ["a value that went", without("MODE")],
    ["an empty value that went", without("EMPTY")],
    ["a variable that came empty", { ...without(""), UNSET: "" }],
    ["a digest for its value", { ...without("MODE"), MODE: digests.MODE! }],
  ] as const)
    ledger.row(name, () =>
      assert.equal(
        EnvironmentInputDigests.restore(digests, changed),
        undefined,
      ),
    );

  ledger.row("names", () => {
    const recorded = EnvironmentInputDigests.of({ Mode: "on" });
    assert.deepEqual(
      EnvironmentInputDigests.restore(recorded, { MODE: "on" }),
      process.platform === "win32" ? { Mode: "on" } : undefined,
    );
    assert.deepEqual(
      EnvironmentInputDigests.restore(recorded, (name) =>
        name === "Mode" ? "on" : undefined,
      ),
      { Mode: "on" },
      "a function owns its rule for names",
    );
  });

  const digest = environmentDigest("production");
  for (const wrong of [
    undefined,
    null,
    [],
    [digest],
    digest,
    1,
    { MODE: "production" },
    { MODE: null },
    { MODE: 1 },
    { MODE: digest.slice(1) },
    { MODE: `${digest}0` },
    { MODE: digest.toUpperCase() },
    { "": digest },
    { MODE: digest, OTHER: "production" },
  ])
    ledger.row(`the wrong shape ${JSON.stringify(wrong)}`, () =>
      assert.equal(EnvironmentInputDigests.is(wrong), false),
    );
  ledger.throwIfFailed("A digest decided otherwise than its value");
}
