import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { LintConfigCase } from "../internal/LintConfigCase";

/**
 * Verifies what one evaluation returns for a config: its value, the
 * contributors of its whole `extends` chain and the bases it leaves to a
 * further evaluation.
 *
 * Paths and package names resolve from the file that declares them, a base
 * comes before the config that extends it, and a typed base needs a project of
 * its own, so the answer asks for it. A value that is no usable declaration is
 * an error that names its cause.
 *
 * 1. Evaluate a JSON config over a script base and a deeper JSON base, and one
 *    that extends a file inside an installed package.
 * 2. Evaluate a config that extends a typed base, and one for a caller that reads
 *    bases and contributors itself.
 * 3. Evaluate every export form a config may have, a text and an array in the
 *    place of the contributors, and the depth limit from both sides.
 * 4. Require the exact reason for a cycle, a malformed `extends` and each
 *    contributor without a source.
 *
 * @evidence contracts/testing.md#behavioral-verification The evaluation the loader processes run imports each authored config and returns its entries, value and records.
 * @evidence contracts/testing.md#independent-expectations Authored directories, literal values and the documented limit of 32 define every answer.
 * @evidence contracts/testing.md#distinguishing-cases Script, JSON, packaged, linked and typed bases, a string and an object contributor, seven export forms, a default that leads back to its own object, 32 against 33 configs, and each malformed value have an expectation of their own.
 * @evidence contracts/testing.md#execution-ownership Runs in the test process over trees of its own and starts nothing. The factory's use of the answer belongs to test_lint_descriptor_decides_from_supplied_evaluations.
 */
export async function test_lint_config_evaluation_follows_bases_and_contributors(): Promise<void> {
  const chain: Record<string, string> = {};
  // Thirty-one bases below a root make 32 configs, the documented limit.
  for (const [name, bases] of [
    ["allowed", 31],
    ["refused", 32],
  ] as const) {
    chain[`${name}/lint.config.json`] = '{"extends":"./0.json"}';
    for (let i = 0; i < bases; ++i)
      chain[`${name}/${i}.json`] =
        i === bases - 1
          ? '{"rules":{"no-var":"error"}}'
          : JSON.stringify({ extends: `./${i + 1}.json` });
  }
  const typedBases = ["base.mts", "base.ts", "base.cts", "upper.TS"];
  const root = LintConfigCase.tree({
    ...chain,
    "package.json": "{}\n",
    "inherited/lint.config.json":
      '\uFEFF{"extends":"./nested/base.mjs","rules":{"no-var":"error"}}',
    "inherited/nested/base.mjs":
      'export default { extends: "./deeper/base.json", plugins: { demo: "./plugin.cjs", named: "contributor" } };\n',
    "inherited/nested/plugin.cjs":
      'module.exports = { source: require("node:path").join(__dirname, "source") };\n',
    "inherited/nested/node_modules/contributor/package.json":
      '{"main":"index.cjs"}',
    "inherited/nested/node_modules/contributor/index.cjs":
      'exports.default = { default: { source: require("node:path").join(__dirname, "source") } };\n',
    "inherited/nested/deeper/base.json": JSON.stringify({
      plugins: { deeper: { source: "/authored/source" } },
    }),
    "packaged/lint.config.json":
      '{"extends":"./node_modules/base-package/base.json"}',
    "packaged/node_modules/base-package/base.json": JSON.stringify({
      plugins: { packaged: { source: "/authored/source" } },
    }),
    ...Object.fromEntries(
      typedBases.flatMap((base) => [
        [
          `typed/${base}.cjs`,
          `module.exports = { extends: "../typed-base/${base}", plugins: { own: { source: "/authored/source" } } };\n`,
        ],
        [`typed-base/${base}`, 'throw new Error("evaluated here");\n'],
      ]),
    ),
    "alias/lint.config.json": '{"extends":"./linked/base.cjs"}',
    "target/base.cjs": 'module.exports = { rules: require("./part.cjs") };\n',
    "target/part.cjs": 'module.exports = { "no-var": "error" };\n',
    "alone/lint.config.cjs":
      'module.exports = { extends: "./missing.json", plugins: { demo: "missing" }, rules: {} };\n',
  });
  const at = (...names: string[]) => path.join(root, ...names);

  const inherited = await LintConfigCase.evaluate(
    at("inherited", "lint.config.json"),
  );
  assert.deepEqual(inherited.entries, [
    { namespace: "deeper", source: "/authored/source" },
    { namespace: "demo", source: at("inherited", "nested", "source") },
    {
      namespace: "named",
      source: at("inherited/nested/node_modules/contributor", "source"),
    },
  ]);
  assert.deepEqual(inherited.value, {
    extends: "./nested/base.mjs",
    rules: { "no-var": "error" },
  });
  watched(inherited, [
    at("inherited", "lint.config.json"),
    at("inherited", "nested", "base.mjs"),
    at("inherited", "nested", "plugin.cjs"),
    at("inherited", "nested", "deeper", "base.json"),
  ]);

  const packaged = await LintConfigCase.evaluate(
    at("packaged", "lint.config.json"),
  );
  assert.deepEqual(packaged.entries, [
    { namespace: "packaged", source: "/authored/source" },
  ]);
  // Naming the file makes it an input, wherever it is.
  watched(packaged, [at("packaged/node_modules/base-package", "base.json")]);

  const failures = new TestFailureLedger();
  for (const base of typedBases)
    await failures.rowAsync(base, async () => {
      const typed = at("typed", `${base}.cjs`);
      const typedBase = at("typed-base", base);
      const asking = await LintConfigCase.evaluate(typed, [
        "outer.json",
        typed,
      ]);
      assert.deepEqual(asking.entries, [
        { configFile: typedBase, chain: ["outer.json", typed, typedBase] },
        { namespace: "own", source: "/authored/source" },
      ]);
      watched(asking, [typed, typedBase]);
    });

  // Node names a module by its physical path, so what a base below a linked
  // directory imports hangs from another URL than the one it was asked by.
  await failures.rowAsync("a linked base", async () => {
    fs.symlinkSync(at("target"), at("alias", "linked"), "junction");
    watched(await LintConfigCase.evaluate(at("alias", "lint.config.json")), [
      at("alias", "linked", "base.cjs"),
      at("target", "base.cjs"),
      at("target", "part.cjs"),
    ]);
  });

  await failures.rowAsync("a caller that reads bases itself", async () => {
    const alone = await LintConfigCase.evaluate(
      at("alone", "lint.config.cjs"),
      null,
    );
    assert.equal(alone.entries, undefined);
    assert.deepEqual(alone.value, {
      extends: "./missing.json",
      plugins: { demo: "missing" },
      rules: {},
    });
  });

  await failures.rowAsync("32 configs", async () => {
    const { entries } = await LintConfigCase.evaluate(
      at("allowed", "lint.config.json"),
    );
    assert.deepEqual(entries, []);
  });
  await failures.rowAsync("33 configs", () =>
    assert.rejects(
      LintConfigCase.evaluate(at("refused", "lint.config.json")),
      /extends chain exceeds the depth limit of 32/,
    ),
  );

  // Every form a config module may export, and what is no config at all.
  const format = { format: { semi: true } };
  for (const [name, text, value] of [
    ["default.mjs", `export default ${JSON.stringify(format)};`, format],
    ["named.mjs", `export const config = ${JSON.stringify(format)};`, format],
    [
      "function.mjs",
      `export default async () => (${JSON.stringify(format)});`,
      format,
    ],
    ["interop.cjs", `exports.default = ${JSON.stringify(format)};`, format],
    [
      "merged.cjs",
      'module.exports = { default: { files: ["a"], rules: { a: "off" } }, rules: { b: "error" } };',
      { files: ["a"], rules: { b: "error" } },
    ],
    [
      "itself.cjs",
      'const config = { rules: { b: "error" } }; config.default = config; module.exports = config;',
      { rules: { b: "error" } },
    ],
    [
      "circular.cjs",
      'const a = { rules: { b: "error" } }; a.default = async () => ({ files: ["a"], default: a }); module.exports = a;',
      { files: ["a"], rules: { b: "error" } },
    ],
    [
      "unknown.cjs",
      "module.exports = { files: [], ignores: [], unknown: 1, env: {} };",
      { files: [], ignores: [] },
    ],
    // A text in the place of the contributors names none and is ignored.
    [
      "plugins-string.cjs",
      'module.exports = { plugins: "./absent.cjs" };',
      { plugins: "./absent.cjs" },
    ],
    ["array.cjs", "module.exports = [{ rules: {} }];", undefined],
    ["scalar.cjs", "module.exports = 42;", undefined],
  ] as const)
    await failures.rowAsync(name, async () => {
      const config = at("forms", name);
      fs.mkdirSync(path.dirname(config), { recursive: true });
      fs.writeFileSync(config, `${text}\n`);
      const result = await LintConfigCase.evaluate(config);
      assert.deepEqual(result.value, value);
      assert.deepEqual(result.entries, []);
    });

  await failures.rowAsync("an array of contributors", async () => {
    const config = at("forms", "plugins-array.json");
    fs.mkdirSync(path.dirname(config), { recursive: true });
    fs.writeFileSync(config, '{"plugins":[{"source":"/authored/source"}]}\n');
    const { entries } = await LintConfigCase.evaluate(config);
    assert.deepEqual(entries, [{ namespace: "0", source: "/authored/source" }]);
  });

  const contributor =
    /contributor "demo" must resolve to an object with a non-empty source string/;
  for (const [name, text, reason] of [
    [
      "cycle.json",
      '{"extends":"./cycle.json"}',
      /extends cycle detected: .*cycle\.json -> .*cycle\.json$/,
    ],
    ["number.json", '{"extends":1}', /extends must be a non-empty string path/],
    [
      "blank.json",
      '{"extends":" "}',
      /extends must be a non-empty string path/,
    ],
    ["missing.json", '{"extends":"./absent.json"}', /ENOENT/],
    ["malformed.json", '{"rules":', /JSON/],
    [
      "thrown.cjs",
      'throw new Error("authored reason");',
      /^Error: authored reason$/,
    ],
    ["plugin-number.json", '{"plugins":{"demo":42}}', contributor],
    ["plugin-object.json", '{"plugins":{"demo":{}}}', contributor],
    ["plugin-source.json", '{"plugins":{"demo":{"source":""}}}', contributor],
    ["plugin-module.json", '{"plugins":{"demo":"./empty.cjs"}}', contributor],
    [
      "plugin-cyclic.cjs",
      "exports.default = exports; module.exports = { plugins: { demo: exports } };",
      contributor,
    ],
    [
      "plugin-missing.json",
      '{"plugins":{"demo":"./absent.cjs"}}',
      /Cannot find module '\.\/absent\.cjs'/,
    ],
  ] as const)
    await failures.rowAsync(name, async () => {
      const config = at("refusals", name);
      fs.mkdirSync(path.dirname(config), { recursive: true });
      fs.writeFileSync(at("refusals", "empty.cjs"), "module.exports = {};\n");
      fs.writeFileSync(config, `${text}\n`);
      await assert.rejects(LintConfigCase.evaluate(config), reason);
    });
  failures.throwIfFailed("Configs were evaluated wrongly.");
}

/** Requires a stable, watched content record of each file. */
function watched(
  result: LintConfigCase.Result,
  files: readonly string[],
): void {
  for (const file of files) {
    const record = result.dependencies!.find(
      (dependency) => dependency.kind === "file" && dependency.path === file,
    );
    assert.deepEqual(
      { ...record, entries: undefined },
      { ...LintConfigCase.fileRecord(file), entries: undefined },
      file,
    );
  }
}
