import assert from "node:assert/strict";
import path from "node:path";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { LintConfigCase } from "../internal/LintConfigCase";

const SET = "LINT_CASE_SET";
const OTHER = "LINT_CASE_OTHER";
const ABSENT = "LINT_CASE_ABSENT";
const WRITTEN = "LINT_CASE_WRITTEN";
const SCRIPT = "npm_lint_case";

/**
 * Verifies that a config sees Node's own environment while its evaluation
 * records which variables it asked for (samchon/ttsc#3906).
 *
 * The evaluation puts an object of its own in the place of `process.env`. A
 * difference from Node's would change a config without a word. A read that is
 * not recorded keeps an old answer, and one that no config made evaluates a
 * shared config again for each package.
 *
 * 1. Ask the environment in every way a config can, through Node's object and
 *    through the observed one. Require the same answer, and the names or the
 *    listing that the question depends on.
 * 2. Require which names a listing leaves out.
 * 3. Evaluate a config whose modules read `process.env`, the `env` of
 *    `node:process` and a name after the first `await`. Require their names
 *    alone, and Node's own object afterward.
 *
 * @evidence contracts/testing.md#behavioral-verification Each question is put to Node's environment and to the observed one, and the evaluation runs real modules through Node's loader.
 * @evidence contracts/testing.md#independent-expectations Node answers each question first, and the authored question states what it depends on.
 * @evidence contracts/testing.md#distinguishing-cases A copy contrasts with a loop that reads some of the names and with one that reads none. An absent name contrasts with one that is set, and a variable of ttsc with one of the user. A name is spelled in another case, which Windows alone finds.
 * @evidence contracts/testing.md#execution-ownership The case sets and removes variables of its own in this process and starts none. A child process copies the environment as a spread does.
 */
export async function test_lint_config_evaluation_observes_the_environment(): Promise<void> {
  process.env[SET] = "one";
  process.env[OTHER] = "";
  process.env[SCRIPT] = "script";
  const failures = new TestFailureLedger();
  try {
    observe(failures);
    await evaluate(failures);
  } finally {
    for (const name of [SET, OTHER, SCRIPT, WRITTEN]) delete process.env[name];
  }
  failures.throwIfFailed("a config sees another environment than Node's");
}

function observe(failures: TestFailureLedger): void {
  type Listing = "names" | "values" | undefined;
  for (const [name, ask, reads, listed] of [
    ["a read", (env) => env[SET], [SET]],
    ["an empty value", (env) => env[OTHER], [OTHER]],
    ["an absent name", (env) => env[ABSENT], [ABSENT]],
    ["another case", (env) => env[SET.toLowerCase()], [SET.toLowerCase()]],
    ["in", (env) => [SET in env, ABSENT in env], [ABSENT, SET]],
    [
      "an own property",
      (env) => [Object.hasOwn(env, SET), Object.hasOwn(env, ABSENT)],
      [ABSENT, SET],
    ],
    [
      "a description",
      (env) => Object.getOwnPropertyDescriptor(env, SET),
      [SET],
    ],
    ["a symbol", (env) => Reflect.get(env, Symbol.iterator), []],
    [
      "variables of ttsc",
      (env) => [
        env.TTSC_LINT_CASE,
        env.TTSX_LINT_CASE,
        env.TEMP,
        env.TMP,
        env.TMPDIR,
        env.WATCH_REPORT_DEPENDENCIES,
      ],
      [],
    ],
    ["the names", (env) => Object.keys(env), [], "names"],
    [
      "some of the names",
      (env) =>
        Object.keys(env)
          .filter((key) => key.startsWith("LINT_CASE_"))
          .map((key) => env[key]),
      [OTHER, SET],
      "names",
    ],
    ["a spread", (env) => ({ ...env }), [], "values"],
    ["the entries", (env) => Object.entries(env), [], "values"],
    // JSON asks an object for a method of this name first.
    ["a JSON text", (env) => JSON.stringify(env), ["toJSON"], "values"],
    [
      "a loop",
      (env) => {
        const copy: Record<string, string | undefined> = {};
        for (const key in env) copy[key] = env[key];
        return copy;
      },
      [],
      "values",
    ],
    [
      "a copy between two reads",
      (env) => [env[SET], { ...env }, env[SCRIPT]],
      [SET, SCRIPT],
      "values",
    ],
    [
      "a write and a deletion",
      (env) => {
        env[WRITTEN] = "1";
        const written = env[WRITTEN];
        env[WRITTEN] = 2 as unknown as string;
        const text = env[WRITTEN];
        return [written, text, delete env[WRITTEN], WRITTEN in env];
      },
      [WRITTEN],
    ],
    [
      "writes of several names",
      (env) => {
        Object.assign(env, { [WRITTEN]: "3" });
        const { [WRITTEN]: written } = env;
        delete env[WRITTEN];
        return written;
      },
      [WRITTEN],
    ],
  ] as [
    string,
    (env: NodeJS.ProcessEnv) => unknown,
    string[],
    Listing | undefined,
  ][])
    failures.row(`the environment asked for ${name}`, () => {
      const environment = LintConfigCase.environment();
      const expected = ask(process.env);
      assert.deepEqual(ask(environment.observed), expected);
      const answer = environment.finalize();
      assert.deepEqual(answer.reads, reads);
      assert.equal(answer.listing?.values, listed && listed === "values");
    });

  // Resolving and compiling a module is no work of the config.
  failures.row("work that is not the config's own", () => {
    const environment = LintConfigCase.environment();
    const { observed } = environment;
    const quiet = environment.quietly(() => ({ ...observed }));
    assert.equal(quiet[SET], "one");
    assert.throws(() =>
      environment.quietly(() => {
        throw new Error(observed[SET]);
      }),
    );
    assert.deepEqual(environment.finalize(), { listing: undefined, reads: [] });
    void observed[SET];
    assert.deepEqual(environment.finalize().reads, [SET]);
  });

  // The packages of a workspace differ in the script that runs.
  failures.row("the names that a listing leaves out", () => {
    const environment = LintConfigCase.environment();
    Object.keys(environment.observed);
    const unlisted = new RegExp(environment.finalize().listing!.unlisted);
    const left = {
      npm_package_name: true,
      NPM_PACKAGE_NAME: true,
      PNPM_PACKAGE_NAME: true,
      INIT_CWD: true,
      PWD: true,
      OLDPWD: true,
      SHLVL: true,
      _: true,
      TTSC_CACHE_DIR: true,
      TEMP: true,
      TMPDIR: true,
      CI: false,
      PATH: false,
      NODE_ENV: false,
      PWD_BACKUP: false,
      MY_TEMP: false,
      XNPM_TOKEN: false,
    };
    assert.deepEqual(
      Object.fromEntries(
        Object.keys(left).map((name) => [name, unlisted.test(name)]),
      ),
      left,
    );
  });
}

async function evaluate(failures: TestFailureLedger): Promise<void> {
  const root = LintConfigCase.tree({
    "package.json": "{}\n",
    "lint.config.mjs": [
      'import { env } from "node:process";',
      'import level from "./level.cjs";',
      "await null;",
      "export default () => ({",
      `  rules: { "no-var": [level, env.${SET}, process.env.${ABSENT}] },`,
      "});",
    ].join("\n"),
    "level.cjs": `module.exports = "${OTHER}" in process.env ? "error" : "off";\n`,
    "copying.cjs": "module.exports = { rules: {}, ...{ ...process.env } };\n",
  });
  const own = process.env;
  await failures.rowAsync("a config that asks for names", async () => {
    const { environment, value } = await LintConfigCase.evaluate(
      path.join(root, "lint.config.mjs"),
      null,
      { compiled: true },
    );
    assert.deepEqual(value, {
      rules: { "no-var": ["error", "one", undefined] },
    });
    assert.deepEqual(environment, {
      listing: undefined,
      reads: [ABSENT, OTHER, SET],
    });
    assert.equal(process.env, own, "the observation outlives the evaluation");
  });
  await failures.rowAsync("a config that copies the environment", async () => {
    const { environment } = await LintConfigCase.evaluate(
      path.join(root, "copying.cjs"),
      null,
      { compiled: true },
    );
    assert.deepEqual(environment?.reads, []);
    assert.equal(environment?.listing?.values, true);
    assert.equal(process.env, own, "the observation outlives the evaluation");
  });
}
