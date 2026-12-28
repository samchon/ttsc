import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import vm from "node:vm";

import { evaluateConfigWithTtsx } from "../../../../../packages/lint/src/createTtscPlugin";
import { LintConfigCase } from "../internal/LintConfigCase";

/**
 * Verifies that both loader programs, as their owners send them, evaluate the
 * named config and answer only through the private result file.
 *
 * The native host sends one program to plain Node and the factory writes the
 * other for ttsx. Each is a small text around the shared evaluation, where a
 * lost placeholder or argument leaves a program that evaluates nothing.
 *
 * 1. Fill the stdin program as the native host does and run it with the arguments
 *    Node would pass, the stdin sentinel included.
 * 2. Take the loader the factory writes for a config, and run it.
 * 3. Require the config's own view of `process.argv`, the result file and an exit
 *    only after a failure, whose reason and inputs are in the file and whose
 *    stack is on stderr.
 *
 * @evidence contracts/testing.md#behavioral-verification Runs the complete text of each program, from its first statement to the file it leaves.
 * @evidence contracts/testing.md#independent-expectations The authored config values, the documented `__ttscLoaderError` envelope and Node's argument order define each file.
 * @evidence contracts/testing.md#distinguishing-cases A config that evaluates contrasts with one that throws an error, a text or null, with one whose required module throws, with one that is not there, and with a value JSON cannot hold beside contributors it can. The stdin program returns no contributors, and the loader returns them.
 * @evidence contracts/testing.md#execution-ownership Both programs run in the test process. The stdin program gets a process object of its own, so its exit is observed and not taken.
 */
export async function test_lint_config_loaders_answer_through_their_private_file(): Promise<void> {
  const root = LintConfigCase.tree({
    "package.json": "{}\n",
    "good.cjs":
      'module.exports = { plugins: { demo: "./plugin.cjs" }, rules: { "no-var": "error" } };\n',
    "plugin.cjs": "module.exports = { source: __dirname };\n",
    "bad.cjs": 'throw new Error("authored reason");\n',
    "text.cjs": 'throw "authored text";\n',
    "null.cjs": "throw null;\n",
    "imported.cjs": 'module.exports = require("./helper.cjs");\n',
    "helper.cjs": 'throw new Error("not ready");\n',
    "circular.cjs":
      "const rules = {}; rules.self = rules; module.exports = { plugins: { demo: { source: __dirname } }, rules };\n",
  });
  const read = (name: string): string =>
    fs.readFileSync(path.join(LintConfigCase.LOADERS, name), "utf8");
  const program = read("config_loader.cjs").replace(
    '"%CONFIG_EVALUATION%";',
    () => read("config_evaluation.cjs"),
  );
  const plain = async (name: string) => {
    const config = path.join(root, name);
    const output = path.join(root, `${name}.plain.json`);
    let stderr = "";
    let exited: number | undefined;
    const host = {
      argv: ["/node", "-", config, output, root],
      env: {},
      exit: (code: number) => void (exited = code),
      platform: process.platform,
      stderr: { write: (text: string) => void (stderr += text) },
    };
    await (vm.compileFunction(
      program.replace(
        /evaluation\.exports\.runLintConfigLoader\(/,
        "return $&",
      ),
      ["process", "require"],
      { importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER },
    )(host, createRequire(import.meta.url)) as Promise<void>);
    return {
      argv: host.argv,
      code: exited,
      result: JSON.parse(fs.readFileSync(output, "utf8")),
      stderr,
    };
  };

  const good = await plain("good.cjs");
  assert.deepEqual(good.argv, [
    "/node",
    path.join(root, "good.cjs"),
    path.join(root, "good.cjs.plain.json"),
    root,
  ]);
  assert.equal(good.code, undefined);
  assert.equal(good.stderr, "");
  assert.deepEqual(Object.keys(good.result), [
    "dependencies",
    "environment",
    "value",
  ]);
  // What a config asks belongs to
  // test_lint_config_evaluation_observes_the_environment. This one asks nothing.
  assert.deepEqual(good.result.environment, { reads: [] });
  assert.deepEqual(good.result.value, {
    plugins: { demo: "./plugin.cjs" },
    rules: { "no-var": "error" },
  });
  assert.deepEqual(
    good.result.dependencies.find(
      (dependency: LintConfigCase.Dependency) =>
        dependency.path === path.join(root, "good.cjs"),
    ),
    LintConfigCase.fileRecord(path.join(root, "good.cjs")),
  );

  // A repair touches one of the files that were read until the failure
  // (samchon/ttsc#3898).
  const failed = (
    result: { dependencies: LintConfigCase.Dependency[] },
    reason: string,
    files: string[],
    name: string,
  ): void => {
    assert.deepEqual(
      Object.keys(result),
      ["__ttscLoaderError", "dependencies", "environment"],
      name,
    );
    assert.equal(
      (result as unknown as { __ttscLoaderError: string }).__ttscLoaderError,
      reason,
      name,
    );
    for (const file of files)
      assert.deepEqual(
        result.dependencies.find(
          (dependency) => dependency.path === path.join(root, file),
        ),
        LintConfigCase.fileRecord(path.join(root, file)),
        `${name} names ${file}`,
      );
  };
  const bad = await plain("bad.cjs");
  assert.equal(bad.code, 1);
  failed(bad.result, "authored reason", ["bad.cjs"], "bad.cjs");
  assert.match(
    bad.stderr,
    /^Error: authored reason\n[\s\S]*bad\.cjs[\s\S]*\n$/,
  );

  // A thrown value need not be an error, nor have a stack or a message.
  for (const [name, reason] of [
    ["text.cjs", "authored text"],
    ["null.cjs", "null"],
  ] as const) {
    const thrown = await plain(name);
    assert.equal(thrown.code, 1, name);
    failed(thrown.result, reason, [name], name);
    assert.equal(thrown.stderr, `${reason}\n`, name);
  }

  // The file to repair is the one that the config requires.
  const imported = await plain("imported.cjs");
  assert.equal(imported.code, 1);
  failed(
    imported.result,
    "not ready",
    ["imported.cjs", "helper.cjs"],
    "imported.cjs",
  );

  // Without a config there is nothing to record, and the reason stays.
  const absent = await plain("absent.cjs");
  assert.equal(absent.code, 1);
  assert.deepEqual(Object.keys(absent.result), ["__ttscLoaderError"]);
  assert.match(absent.result.__ttscLoaderError, /ENOENT/);

  const circular = await plain("circular.cjs");
  assert.equal(circular.code, 1);
  assert.match(circular.result.__ttscLoaderError, /circular/i);

  // The factory's loader. Its private directory is gone when the answer is
  // read, so the captured text answers into this tree.
  for (const name of ["good.cjs", "circular.cjs"]) {
    const config = path.join(root, name);
    const output = path.join(root, `${name}.typed.json`);
    const loader = path.join(root, `${name}.loader.mts`);
    const record = path.join(root, "record");
    fs.mkdirSync(path.join(record, "identities"), { recursive: true });
    evaluateConfigWithTtsx(LintConfigCase.context(config), config, [config], {
      env: { TTSC_PLUGIN_RECORD_ROOT: record, TTSC_TTSX_BINARY: "native-ttsx" },
      execPath: process.execPath,
      platform: process.platform,
      run: (_command, args) => {
        const file = args.at(-1)!;
        const answer = path.join(path.dirname(file), "result.json");
        const source = fs.readFileSync(file, "utf8");
        assert.equal(source.split(JSON.stringify(answer)).length, 2);
        fs.writeFileSync(
          loader,
          source.replace(JSON.stringify(answer), () => JSON.stringify(output)),
        );
        fs.writeFileSync(answer, "{}");
        return { pid: 1, signal: null, status: 0, stdout: null };
      },
    });
    await (
      (await import(pathToFileURL(loader).href)) as { default: Promise<void> }
    ).default;
    const { entries, environment, value } = JSON.parse(
      fs.readFileSync(output, "utf8"),
    );
    assert.deepEqual(entries, [{ namespace: "demo", source: root }], name);
    assert.deepEqual(environment, { reads: [] }, name);
    if (name === "good.cjs") assert.deepEqual(value, good.result.value);
    else assert.equal(value, undefined, "a value JSON cannot hold is left out");
  }
}
