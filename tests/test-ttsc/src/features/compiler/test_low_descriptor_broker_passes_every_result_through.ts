import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { runSynchronously } from "../../../../../packages/ttsc/src/system/process/runSynchronously";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { answerCommands } from "../../internal/answerCommands";

/** What the broker's own spawn returns for the target. */
interface ITargetResult {
  error?: Error;
  pid: number;
  signal: NodeJS.Signals | null;
  status: number | null;
}

/**
 * Verifies a launch that ran out of low descriptors reports exactly what its
 * program did, through one broker and only where that can help.
 *
 * The broker stands between ttsc and Go or a descriptor evaluator, so a class
 * of failure it changes becomes a wrong diagnosis: a crash read as a compiler
 * error, or a missing program read as a broken broker.
 *
 * 1. Compare the broker's request, then run its program against a supplied spawn
 *    and compare what the target receives.
 * 2. Pass every way a target ends through the report file and back.
 * 3. Name a broker that failed itself, and never leave a report behind.
 * 4. Retry only for that error, and not on Windows.
 *
 * @evidence contracts/testing.md#behavioral-verification The production launch runs whole and the broker's emitted program is executed, with only its own `child_process` supplied.
 * @evidence contracts/testing.md#independent-expectations Requests and results are literals of Node's spawn contract; the errors carry the fields Node gives them.
 * @evidence contracts/testing.md#distinguishing-cases Success, a nonzero status, a signal, a missing program, a timeout, a spawn that throws, one file for both streams, a broker that cannot start, fails, is killed, or writes no or a cut report, and errors and systems without a retry.
 * @evidence contracts/testing.md#execution-ownership A unit over one private folder; both launches are answered here, so no process starts.
 */
export function test_low_descriptor_broker_passes_every_result_through(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-low-descriptors-"),
  );
  const stdout = path.join(root, "stdout");
  const stderr = path.join(root, "stderr");
  const literal = 'literal $() `" ; & | argument';
  const exhausted = Object.assign(new Error("spawnSync tool EBADF"), {
    code: "EBADF",
  });
  const native = createRequire(import.meta.url);
  const targets: { args: string[]; command: string; options: object }[] = [];

  /** Run the broker's program as Node would, with `target` as its spawn. */
  const broker = (
    { args }: answerCommands.ICommand,
    target: () => ITargetResult,
  ): void => {
    const [, program, separator, ...rest] = args as string[];
    assert.equal(separator, "--");
    new Function("require", "process", program!)(
      (name: string) =>
        name === "node:child_process"
          ? {
              spawnSync: (
                command: string,
                given: string[],
                options: { stdio: ["ignore", number, number] },
              ) => {
                const { stdio, ...others } = options;
                assert.equal(stdio[0], "ignore");
                fs.writeSync(stdio[1], "printed ");
                fs.writeSync(stdio[2], "diagnosed");
                targets.push({ args: given, command, options: others });
                return target();
              },
            }
          : native(name),
      { argv: ["/node", ...rest] },
    );
  };
  const launch = (
    answer: (command: answerCommands.ICommand) => answerCommands.IReply,
    options: Partial<runSynchronously.Options> = {},
    output = { stderr, stdout },
    platform: NodeJS.Platform = "darwin",
    first: Error = exhausted,
  ) => {
    const brokers: answerCommands.ICommand[] = [];
    let attempts = 0;
    const result = answerCommands(
      () => (++attempts, { error: first }),
      () =>
        runSynchronously(
          "/tool",
          ["build", literal],
          {
            cwd: root,
            deadlineMs: "none",
            env: { TTSC_UNIT_VALUE: "kept" },
            origin: "unit",
            // The refused start writes nothing, and the broker opens the paths.
            output: {
              stderrFd: -1,
              stderrPath: output.stderr,
              stdoutFd: -1,
              stdoutPath: output.stdout,
            },
            ...options,
          },
          { platform },
        ),
      (command) => {
        brokers.push(command);
        return answer(command);
      },
    );
    assert.equal(attempts, 1);
    assert.deepEqual(
      fs.readdirSync(root).filter((name) => !/^std(out|err)$/.test(name)),
      [],
      "no report stays",
    );
    return { brokers, result };
  };
  const through =
    (target: () => ITargetResult) =>
    (command: answerCommands.ICommand): answerCommands.IReply => {
      broker(command, target);
      return {};
    };
  const succeeded = (): ITargetResult => ({ pid: 7, signal: null, status: 0 });

  // 1. The request, and what reaches the target.
  const first = launch(through(succeeded), {
    argv0: "go",
    deadlineMs: 1_000,
  });
  const [request] = first.brokers as [answerCommands.ICommand];
  assert.equal(request.binary, process.execPath);
  assert.equal(request.args[0], "-e");
  assert.equal(request.cwd, root);
  assert.deepEqual(request.env, { TTSC_UNIT_VALUE: "kept" });
  assert.deepEqual(request.options.stdio, ["ignore", 1, 2]);
  assert.equal(request.options.shell, false);
  assert.equal(request.options.windowsHide, true);
  assert.equal(request.options.timeout, 6_000, "the target times out first");
  assert.deepEqual(targets, [
    {
      args: ["build", literal],
      command: "/tool",
      options: {
        argv0: "go",
        killSignal: "SIGKILL",
        shell: false,
        timeout: 1_000,
      },
    },
  ]);
  assert.equal(fs.readFileSync(stdout, "utf8"), "printed ");
  assert.equal(fs.readFileSync(stderr, "utf8"), "diagnosed");
  const unlimited = launch(through(succeeded));
  assert.equal(unlimited.brokers[0]!.options.timeout, undefined);
  assert.deepEqual(targets[1]!.options, { shell: false });
  launch(through(succeeded), {}, { stderr: stdout, stdout });
  assert.equal(fs.readFileSync(stdout, "utf8"), "printed diagnosed");

  // 2. How a target ends.
  const ledger = new TestFailureLedger();
  const missing = Object.assign(new Error("spawnSync /tool ENOENT"), {
    code: "ENOENT",
    errno: -2,
    path: "/tool",
    spawnargs: ["build"],
    syscall: "spawnSync /tool",
  });
  const timeout = Object.assign(new Error("spawnSync /tool ETIMEDOUT"), {
    code: "ETIMEDOUT",
  });
  const invalid = Object.assign(new TypeError("must be a string"), {
    code: "ERR_INVALID_ARG_TYPE",
  });
  for (const [name, expected, target] of [
    ["success", succeeded()],
    ["a status", { pid: 7, signal: null, status: 23 }],
    ["a signal", { pid: 7, signal: "SIGTERM", status: null }],
    [
      "a missing program",
      { error: missing, pid: 0, signal: null, status: null },
    ],
    ["a timeout", { error: timeout, pid: 7, signal: "SIGKILL", status: null }],
    [
      "a refused launch",
      { error: invalid, pid: 0, signal: null, status: null },
      () => {
        throw invalid;
      },
    ],
  ] as [string, ITargetResult, (() => never)?][])
    ledger.row(`a target ends in ${name}`, () => {
      const { brokers, result } = launch(through(target ?? (() => expected)));
      assert.equal(brokers.length, 1);
      assert.deepEqual(
        { pid: result.pid, signal: result.signal, status: result.status },
        { pid: expected.pid, signal: expected.signal, status: expected.status },
      );
      assert.equal(result.error?.message, expected.error?.message);
      // Every field Node gives an error, its name included.
      assert.deepEqual(
        { ...result.error },
        expected.error === undefined
          ? {}
          : Object.assign({ name: expected.error.name }, expected.error),
      );
    });

  // 3. A broker that failed is no answer of the target.
  const refused = Object.assign(new Error("spawnSync node EAGAIN"), {
    code: "EAGAIN",
  });
  assert.equal(launch(() => ({ error: refused })).result.error, refused);
  for (const [name, answer, message] of [
    ["a status", () => ({ status: 1 }), /broker failed: exited with status 1$/],
    [
      "a signal",
      () => ({ signal: "SIGKILL" }),
      /broker failed: exited with status null$/,
    ],
    ["no report", () => ({}), /broker failed: ENOENT/],
    [
      "a cut report",
      ({ args }) => {
        fs.writeFileSync(args[3]!, '{"pid":');
        return {};
      },
      /broker failed: .*JSON/,
    ],
    [
      "a report before a failure",
      (command) => {
        broker(command, succeeded);
        return { status: 1 };
      },
      /broker failed: exited with status 1$/,
    ],
  ] as [
    string,
    (command: answerCommands.ICommand) => answerCommands.IReply,
    RegExp,
  ][])
    ledger.row(`the broker ends in ${name}`, () => {
      const { result } = launch(answer);
      assert.match(result.error!.message, message);
      assert.equal((result.error as NodeJS.ErrnoException).code, "EIO");
      assert.deepEqual([result.status, result.signal], [null, null]);
    });

  // 4. When there is a retry.
  const never = (): answerCommands.IReply => assert.fail("no broker");
  const files = { stderr, stdout };
  for (const [name, platform, error] of [
    ["Windows", "win32", exhausted],
    ["another error", "linux", missing],
  ] as const)
    ledger.row(`no retry for ${name}`, () => {
      const { result } = launch(never, {}, files, platform, error);
      assert.equal(result.error, error);
    });
  const wordless = new Error("posix_spawn: EBADF");
  const retried = launch(through(succeeded), {}, files, "linux", wordless);
  assert.deepEqual([retried.brokers.length, retried.result.status], [1, 0]);
  ledger.throwIfFailed("The broker changed what a launch reports");
}
