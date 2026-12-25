import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";

interface IHost {
  argv: string[];
  exitCode?: number;
  exit(code: number): void;
  stderr: { write(text: string): void };
  stdout: { write(text: string, done?: () => void): void };
}
interface IResolutions {
  createResolutionInputRecorder(): unknown;
  observeResolutions(recorder: unknown): void;
}
interface IProgram {
  runBannerConfigLoader(
    resolutions: IResolutions,
    host: IHost,
    load: () => Promise<unknown>,
  ): Promise<void>;
  runBannerScriptConfigLoader(
    resolutions: IResolutions,
    host: IHost,
  ): Promise<void>;
}

/**
 * Verifies the program that evaluates an executable banner.config answers for
 * every shape of export, and for every way an evaluation can fail.
 *
 * The driver runs `driver/config_evaluation.cjs` in a Node.js process of its
 * own. The program takes that process and the resolution recorder as
 * parameters, so its whole behavior is visible here. The Go case
 * `TestConfigLoaderProcess` proves that the driver sends exactly this file and
 * how it reads the answer.
 *
 * 1. Evaluate each export and compare the one JSON answer with its recorded
 *    inputs.
 * 2. Evaluate a config that prints and one that resolves while it runs, and
 *    require the text on stderr and the order of the recorder's steps.
 * 3. Fail the import, the function, the recorder and the export's shape, and
 *    require the reason, the stack and the exit.
 * 4. Import a real config file named by the first argument.
 *
 * @evidence contracts/testing.md#behavioral-verification The authored program runs over supplied module namespaces and writes one answer per evaluation: the selected value with the four observations, or the reason with the same observations, its stack on stderr and exit code 1. An outer text stops the unwrapping of defaults, while a default beats a named text.
 * @evidence contracts/testing.md#independent-expectations Values, observations, messages and the order of steps are literals of this case. The recorder and the process are plain objects that note what they were asked.
 * @evidence contracts/testing.md#distinguishing-cases Named, default, transpiled and computed exports differ in where the value sits. Failures before, during and after the import differ in their step, and a thrown value that is no Error still has a reason. The exit code is set before the reason is written, and the exit waits for that write.
 * @evidence contracts/testing.md#execution-ownership The matching src/features function calls the program in the source-unit process. One small config file is imported from a temporary directory that is removed in finally, and nothing is started.
 */
export async function test_banner_config_evaluation_answers_for_every_export(): Promise<void> {
  // The driver sends the text around `module` and `require` alone, so another
  // name of a CommonJS file must not be used.
  const module: { exports: unknown } = { exports: {} };
  vm.compileFunction(
    fs.readFileSync(
      new URL(
        "../../../../packages/banner/driver/config_evaluation.cjs",
        import.meta.url,
      ),
      "utf8",
    ),
    ["module", "require"],
    { importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER },
  )(module, createRequire(import.meta.url));
  const program = module.exports as IProgram;
  const observations = {
    complete: true,
    hashes: { input: "digest" },
    inputs: ["input"],
    realpaths: { input: null },
  };
  // evaluate runs one program and returns every step it took in order.
  const evaluate = async (
    run: (resolutions: IResolutions, host: IHost) => Promise<void>,
    argument: string = "",
    broken?: Error,
  ): Promise<{ code?: number; steps: string[] }> => {
    const steps: string[] = [];
    const recorder = {
      finish: () => {
        steps.push("finish");
        return { ...observations, unknown: "not a part of the answer" };
      },
      recordFile: (file: string) => steps.push(`record ${file}`),
    };
    const host: IHost = {
      argv: ["node", argument],
      exit: (code) => steps.push(`exit ${code}`),
      stderr: { write: (text) => steps.push(`stderr ${text}`) },
      stdout: {
        write: (text, done) => {
          steps.push(`stdout ${host.exitCode ?? 0} ${text}`);
          done?.();
        },
      },
    };
    await run(
      {
        createResolutionInputRecorder: () => {
          if (broken) throw broken;
          return recorder;
        },
        observeResolutions: (given) => {
          assert.equal(given, recorder);
          steps.push("observe");
        },
      },
      host,
    );
    return { code: host.exitCode, steps };
  };
  const answer = (value: unknown): string =>
    `stdout 0 \n${JSON.stringify({ value, ...observations })}`;

  // Unwrapping ends even where every default has another.
  const endless: { default?: unknown } = {};
  endless.default = endless;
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
    assert.deepEqual(
      await evaluate((resolutions, host) =>
        program.runBannerConfigLoader(resolutions, host, async () => exported),
      ),
      { code: undefined, steps: ["observe", "finish", answer(value)] },
      label,
    );

  // Standard output is the answer's alone, whenever the config prints.
  assert.deepEqual(
    await evaluate((resolutions, host) =>
      program.runBannerConfigLoader(resolutions, host, async () => {
        host.stdout.write("imported");
        return {
          default: () => {
            host.stdout.write("called");
            return { text: "printed" };
          },
        };
      }),
    ),
    {
      code: undefined,
      steps: [
        "observe",
        "stderr imported",
        "stderr called",
        "finish",
        answer({ text: "printed" }),
      ],
    },
  );

  const order: string[] = [];
  const phased = await evaluate((resolutions, host) =>
    program.runBannerConfigLoader(
      {
        createResolutionInputRecorder: () => ({
          finish: () => {
            order.push("finish");
            return observations;
          },
        }),
        observeResolutions: () => order.push("observe"),
      },
      host,
      async () => {
        order.push("import");
        return {
          default: async () => {
            await Promise.resolve();
            order.push("call");
            return { text: "called" };
          },
        };
      },
    ),
  );
  assert.deepEqual(order, ["observe", "import", "call", "finish"]);
  assert.deepEqual(phased.steps, [answer({ text: "called" })]);

  const refused = async (
    load: () => Promise<unknown>,
    reason: string,
    stack: string,
    broken?: Error,
  ): Promise<void> => {
    const { code, steps } = await evaluate(
      (resolutions, host) =>
        program.runBannerConfigLoader(resolutions, host, load),
      "",
      broken,
    );
    assert.equal(code, 1);
    const [printed = "", ...rest] = steps.filter(
      (step) => step !== "observe" && step !== "finish",
    );
    assert.ok(printed.startsWith(`stderr ${stack}`), printed);
    // The reader of an Error gets its stack.
    assert.equal(/\n +at /.test(printed), /^\w*Error: /.test(stack), printed);
    // The inputs of a failure decide when it is worth another evaluation. Only
    // an evaluation without a recorder has none.
    assert.deepEqual(rest, [
      `stdout 1 \n${JSON.stringify({
        __ttscLoaderError: reason,
        ...(broken ? {} : observations),
      })}`,
      "exit 1",
    ]);
  };
  const shape =
    'config file must export an object with a non-empty "text" string';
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
    await refused(async () => exported, shape, `Error: ${shape}`);
  const thrown = (error: unknown) => async (): Promise<unknown> => {
    throw error;
  };
  await refused(
    thrown(new TypeError("no import")),
    "no import",
    "TypeError: no import",
  );
  await refused(thrown("plain text"), "plain text", "plain text");
  await refused(thrown(undefined), "undefined", "undefined");
  await refused(
    async () => ({ default: thrown(new Error("no call")) }),
    "no call",
    "Error: no call",
  );
  await refused(
    async () => assert.fail("a config ran without a recorder"),
    "no recorder",
    "Error: no recorder",
    new Error("no recorder"),
  );

  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "ttsc-banner-evaluation-"),
  );
  try {
    const file = path.join(root, "banner.config.mjs");
    fs.writeFileSync(
      file,
      'export default { text: import.meta.url.length > 0 ? "imported" : "" };',
    );
    assert.deepEqual(
      await evaluate(program.runBannerScriptConfigLoader, file),
      {
        code: undefined,
        steps: [
          `record ${file}`,
          "observe",
          "finish",
          answer({ text: "imported" }),
        ],
      },
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
