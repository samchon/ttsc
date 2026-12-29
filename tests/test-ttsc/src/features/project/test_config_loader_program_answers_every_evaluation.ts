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
type Read = (exported: unknown) => unknown;
interface IProgram {
  runConfigLoader(
    resolutions: IResolutions,
    host: IHost,
    read: Read,
    load: () => Promise<unknown>,
  ): Promise<void>;
  runScriptConfigLoader(
    resolutions: IResolutions,
    host: IHost,
    read: Read,
  ): Promise<void>;
}

/**
 * Verifies the program that evaluates an executable plugin config writes one
 * answer, whether the evaluation succeeds or fails.
 *
 * `configloader.Loader` runs `driver/configloader/config_evaluation.cjs` in a
 * Node.js process of its own. The program takes that process, the resolution
 * recorder and the plugin's reader as parameters, so its whole behavior is
 * visible here. The Go case `TestAConfigIsEvaluatedByOneProcess` proves that
 * the loader sends exactly this file and how it reads the answer.
 *
 * 1. Evaluate a config that prints and one that resolves while its reader runs,
 *    and require the text on stderr and the order of the recorder's steps.
 * 2. Fail the import, the reader and the recorder, and require the reason, the
 *    stack and the exit.
 * 3. Import a real config file named by the first argument.
 *
 * @evidence contracts/testing.md#behavioral-verification The authored program runs over a supplied import and reader and writes one answer per evaluation: the read value with the four observations, or the reason with the same observations, its stack on stderr and exit code 1.
 * @evidence contracts/testing.md#independent-expectations Values, observations, messages and the order of steps are literals of this case. The recorder and the process are plain objects that note what they were asked.
 * @evidence contracts/testing.md#distinguishing-cases Failures before, during and after the import differ in their step, and a thrown value that is no Error still has a reason. The exit code is set before the reason is written, and the exit waits for that write.
 * @evidence contracts/testing.md#execution-ownership The matching src/features function calls the program in the source-unit process. One small config file is imported from a temporary directory that is removed in finally, and nothing is started.
 */
export async function test_config_loader_program_answers_every_evaluation(): Promise<void> {
  // The loader sends the text around `module` and `require` alone, so another
  // name of a CommonJS file must not be used.
  const module: { exports: unknown } = { exports: {} };
  vm.compileFunction(
    fs.readFileSync(
      new URL(
        "../../../../../packages/ttsc/driver/configloader/config_evaluation.cjs",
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
    run: (
      resolutions: IResolutions,
      host: IHost,
      step: (text: string) => void,
    ) => Promise<void>,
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
      (text) => steps.push(text),
    );
    return { code: host.exitCode, steps };
  };
  const answer = (value: unknown): string =>
    `stdout 0 \n${JSON.stringify({ value, ...observations })}`;

  // Standard output is the answer's alone, whenever the config prints. The
  // inputs end only after the reader, which can call into the config.
  const exported = { default: "exported" };
  assert.deepEqual(
    await evaluate((resolutions, host, step) =>
      program.runConfigLoader(
        resolutions,
        host,
        async (given) => {
          assert.equal(given, exported);
          host.stdout.write("called");
          await Promise.resolve();
          step("read");
          return { read: true };
        },
        async () => {
          host.stdout.write("imported");
          return exported;
        },
      ),
    ),
    {
      code: undefined,
      steps: [
        "observe",
        "stderr imported",
        "stderr called",
        "read",
        "finish",
        answer({ read: true }),
      ],
    },
  );

  const refused = async (
    load: () => Promise<unknown>,
    read: Read,
    reason: string,
    stack: string,
    broken?: Error,
  ): Promise<void> => {
    const { code, steps } = await evaluate(
      (resolutions, host) =>
        program.runConfigLoader(resolutions, host, read, load),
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
  const thrown = (error: unknown) => async (): Promise<never> => {
    throw error;
  };
  const unread = (): never => assert.fail("a failed import was read");
  await refused(
    thrown(new TypeError("no import")),
    unread,
    "no import",
    "TypeError: no import",
  );
  await refused(thrown("plain text"), unread, "plain text", "plain text");
  await refused(thrown(undefined), unread, "undefined", "undefined");
  await refused(
    async () => exported,
    thrown(new Error("no value")),
    "no value",
    "Error: no value",
  );
  await refused(
    async () => assert.fail("a config ran without a recorder"),
    unread,
    "no recorder",
    "Error: no recorder",
    new Error("no recorder"),
  );

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-config-program-"));
  try {
    const file = path.join(root, "plugin.config.mjs");
    fs.writeFileSync(file, "export default typeof import.meta.url;");
    assert.deepEqual(
      await evaluate(
        (resolutions, host) =>
          program.runScriptConfigLoader(
            resolutions,
            host,
            (given) => (given as { default: unknown }).default,
          ),
        file,
      ),
      {
        code: undefined,
        steps: [`record ${file}`, "observe", "finish", answer("string")],
      },
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
