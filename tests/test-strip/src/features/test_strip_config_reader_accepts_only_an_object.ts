import assert from "node:assert/strict";
import { createRequire } from "node:module";

/**
 * Verifies which value the strip driver takes out of an executable config.
 *
 * The driver gives `driver/config_reader.cjs` to the process that evaluates the
 * config, and the reader gets what the config exports. A transpiled module has
 * its default below another one, and a config can be a function.
 *
 * 1. Read each accepted export and compare the plain value.
 * 2. Refuse every export that leads to no object, with the reason.
 *
 * @evidence contracts/testing.md#behavioral-verification The authored reader runs over supplied module namespaces. Every default is unwrapped down to the object that has none, and an array is no object here.
 * @evidence contracts/testing.md#independent-expectations Exports, values and the reason are literals of this case.
 * @evidence contracts/testing.md#distinguishing-cases Named, default, transpiled and computed exports differ in where the value sits. A function that returns a function is called once.
 * @evidence contracts/testing.md#execution-ownership The matching src/features function calls the reader in the source-unit process. No file is written and nothing is started.
 */
export async function test_strip_config_reader_accepts_only_an_object(): Promise<void> {
  const read = createRequire(import.meta.url)(
    "../../../../packages/strip/driver/config_reader.cjs",
  ) as (exported: unknown) => Promise<unknown>;

  // Unwrapping ends even where every default has another.
  const endless: { default?: unknown; toJSON: () => unknown } = {
    toJSON: () => ({ calls: ["endless"] }),
  };
  endless.default = endless;
  const accepted: [string, unknown, unknown][] = [
    [
      "a default beside named keys",
      { calls: ["named"], default: { calls: ["default"] } },
      { calls: ["default"] },
    ],
    [
      "a default below transpiled defaults",
      { default: { default: { default: { calls: ["nested"] } } } },
      { calls: ["nested"] },
    ],
    ["a module without a default", { calls: ["named"] }, { calls: ["named"] }],
    ["an empty object", { default: {} }, {}],
    ["a default that leads to itself", endless, { calls: ["endless"] }],
    [
      "an async function under a default",
      { default: { default: async () => ({ statements: ["debugger"] }) } },
      { statements: ["debugger"] },
    ],
    [
      "a value JSON writes in its own way",
      { default: { calls: undefined, toJSON: () => ({ calls: ["json"] }) } },
      { calls: ["json"] },
    ],
  ];
  for (const [label, exported, value] of accepted)
    assert.deepEqual(await read(exported), value, label);

  for (const exported of [
    { default: null },
    { default: undefined },
    { default: "calls" },
    { default: [] },
    { default: () => null },
    { default: () => () => ({}) },
  ])
    await assert.rejects(read(exported), {
      message: "strip config file must export an object",
    });
}
