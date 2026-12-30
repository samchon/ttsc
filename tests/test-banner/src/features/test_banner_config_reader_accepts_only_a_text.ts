import assert from "node:assert/strict";
import { createRequire } from "node:module";

/**
 * Verifies which value the banner driver takes out of an executable config.
 *
 * The driver gives `driver/config_reader.cjs` to the process that evaluates the
 * config, and the reader gets what the config exports. A transpiled module has
 * its default below another one, and a config can be a function.
 *
 * 1. Read each accepted export and compare the plain value.
 * 2. Refuse every export that leads to no text, with the reason.
 *
 * @evidence contracts/testing.md#behavioral-verification The authored reader runs over supplied module namespaces. An outer text stops the unwrapping of defaults, while a default beats a named text.
 * @evidence contracts/testing.md#independent-expectations Exports, values and the reason are literals of this case.
 * @evidence contracts/testing.md#distinguishing-cases Named, default, transpiled and computed exports differ in where the value sits. A text of another type, a bare text and a function that returns a function are no banner.
 * @evidence contracts/testing.md#execution-ownership The matching src/features function calls the reader in the source-unit process. No file is written and nothing is started.
 */
export async function test_banner_config_reader_accepts_only_a_text(): Promise<void> {
  const read = createRequire(import.meta.url)(
    "../../../../packages/banner/driver/config_reader.cjs",
  ) as (exported: unknown) => Promise<unknown>;

  const accepted: [string, unknown, unknown][] = [
    [
      "a default beside a named text",
      { text: "named", default: { text: "default" } },
      { text: "default" },
    ],
    [
      "an outer text over a nested default",
      { default: { text: "outer", default: { text: "inner" } } },
      { text: "outer" },
    ],
    [
      "a default below transpiled defaults",
      { default: { default: { default: { text: "nested" } } } },
      { text: "nested" },
    ],
    ["a module without a default", { text: "named" }, { text: "named" }],
    [
      "an async function under a default",
      { default: { default: async () => ({ text: "called" }) } },
      { text: "called" },
    ],
    [
      "a function over keys the driver does not read",
      { default: () => ({ text: "kept", other: 1 }) },
      { text: "kept" },
    ],
  ];
  for (const [label, exported, value] of accepted)
    assert.deepEqual(await read(exported), value, label);

  // Unwrapping ends even where every default has another.
  const endless: { default?: unknown } = {};
  endless.default = endless;
  for (const exported of [
    { default: { other: true } },
    { default: { text: 1 } },
    { default: null },
    { default: undefined },
    { default: "text" },
    endless,
    { default: () => null },
    { default: () => () => ({ text: "twice" }) },
  ])
    await assert.rejects(read(exported), {
      message:
        'config file must export an object with a non-empty "text" string',
    });
}
