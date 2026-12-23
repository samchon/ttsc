import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import type childProcess from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { Worker, setEnvironmentData } from "node:worker_threads";

import { createCaseSensitivityObservations } from "../../../../../packages/ttsc/src/internal/pathIdentity/createCaseSensitivityObservations";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import type { UnitWorkerPool } from "../../../../utils/src/internal/UnitWorkerPool";
import { answerDirectoryCaseQuery } from "../../../../utils/src/internal/answerDirectoryCaseQuery";
import { createUnitRefusals } from "../../../../utils/src/internal/createUnitRefusals";
import { guardUnitProcesses } from "../../../../utils/src/internal/guardUnitProcesses";

/**
 * Verifies no unit case can start a process, however it asks and even when the
 * product swallows the error.
 *
 * Windows answers for an empty directory only through a program. Any case can
 * ask, so that one query is finished in process.
 *
 * 1. Guard a module object of its own, call each start with and without arguments,
 *    and require a refusal that names the case and the command.
 * 2. Require the refusals of the open case only, and nothing of an earlier one.
 *    The runner hears of a refusal as it happens, with its stack, and of one
 *    outside every case through a listener of its own.
 * 3. Start a program through both module systems in a thread that evaluates its
 *    source, which skips `--import`, in one that loads a file, and in one with
 *    flags of its own. Each refusal is a line on the descriptor of the pool.
 * 4. Let the product's own observation ask about an empty Windows directory in
 *    this guarded thread, and require the policy of a new directory. Change
 *    each word of the query and require the refusal.
 *
 * @evidence contracts/testing.md#behavioral-verification The guard replaces the functions of an object the case supplies, and the case calls them as a product would. A file in place of the pool's pipe shows what the installed guard of a thread writes.
 * @evidence contracts/testing.md#independent-expectations Node's documentation names the seven functions and process.execve; its asynchronous ones build a ChildProcess and call its spawn method with the file and argv, whose first entry is the program itself.
 * @evidence contracts/testing.md#distinguishing-cases Five entry points, a runtime without execve, options in place of arguments, no case, a second case and a thread that inherits the guard differ. The case policy query differs from its neighbors by one word. The installation in this thread proves itself before the first case.
 * @evidence contracts/testing.md#execution-ownership An in-process unit. Its worker threads are no processes and start none.
 */
export async function test_unit_process_guard_refuses_every_start(): Promise<void> {
  class ChildProcess {
    public spawn(_options: object): string {
      return "started";
    }
  }
  const start = (..._args: unknown[]): string => "started";
  const target = {
    ChildProcess,
    execFileSync: start,
    execSync: start,
    spawnSync: start,
  };
  const strays: string[] = [];
  const { enter, refuse } = createUnitRefusals((deed, stack) =>
    strays.push(deed, stack),
  );
  const runtime = { execve: start };
  const older = {};
  for (const process of [runtime, older])
    guardUnitProcesses(
      target as unknown as typeof childProcess,
      process,
      answerDirectoryCaseQuery,
      refuse,
    );
  assert.deepEqual(older, {});

  assert.throws(() => target.spawnSync("hg"), {
    message: "A unit case must not start hg",
  });
  const [stray, stack] = strays.splice(0);
  assert.equal(stray, "start hg");
  assert.match(stack!, /test_unit_process_guard_refuses_every_start/);

  const first = enter("test_first");
  const refuses = (run: () => unknown, command: string): void =>
    assert.throws(run, {
      message: `A unit case must not start ${command}: test_first`,
    });
  refuses(() => target.spawnSync("go", ["env", "-json"]), "go env -json");
  refuses(() => target.execFileSync("git", { cwd: "." }), "git");
  refuses(() => target.execSync("tsc -p ."), "tsc -p .");
  refuses(
    () =>
      new ChildProcess().spawn({
        file: process.execPath,
        args: [process.execPath, "-e", ""],
      }),
    `${process.execPath} -e `,
  );
  refuses(() => new ChildProcess().spawn({ file: "ttsc" }), "ttsc");
  refuses(() => runtime.execve("/bin/sh", ["sh", "-c"]), "/bin/sh sh -c");
  const commands = [
    "go env -json",
    "git",
    "tsc -p .",
    `${process.execPath} -e `,
    "ttsc",
    "/bin/sh sh -c",
  ].map((command) => `start ${command}`);
  assert.deepEqual(first(), commands);

  const heard: string[][] = [];
  const second = enter("test_second", (...told) => heard.push(told));
  assert.deepEqual([second(), heard], [[], []]);
  assert.throws(() => target.spawnSync("go"), /start go: test_second$/);
  assert.equal(heard.length, 1);
  assert.equal(heard[0]![0], "start go");
  assert.match(heard[0]![1]!, /test_unit_process_guard_refuses_every_start/);
  assert.deepEqual(second(), ["start go"]);
  assert.deepEqual(first(), commands);

  const source = `(async () => {
      const refusals = [];
      for (const owner of [require("node:child_process"), await import("node:child_process")])
        for (const start of ["exec", "execFile", "execFileSync", "execSync", "fork", "spawn", "spawnSync"])
          try {
            owner[start]("ttsc-unit-guard");
          } catch (error) {
            refusals.push(error.message);
          }
      require("node:worker_threads").parentPort.postMessage(refusals);
    })()`;
  const root = TestProject.tmpdir("ttsc-unit-guard-");
  const file = path.join(root, "thread.cjs");
  fs.writeFileSync(file, source);
  const pipe = path.join(root, "pipe");
  const ledger = new TestFailureLedger();
  for (const [name, start] of [
    ["evaluated source", () => new Worker(source, { eval: true })],
    ["a file", () => new Worker(file)],
    ["flags of its own", () => new Worker(file, { execArgv: [] })],
  ] as const)
    await ledger.rowAsync(name, async () => {
      const descriptor = fs.openSync(pipe, "w");
      setEnvironmentData(CHANNEL, descriptor);
      try {
        // A thread copies the environment data as it is constructed.
        const thread = start();
        setEnvironmentData(CHANNEL, undefined);
        try {
          const messages = await new Promise<string[]>((resolve, reject) => {
            thread.once("message", resolve);
            thread.once("error", reject);
          });
          assert.equal(messages.length, 14);
          for (const message of messages)
            assert.match(message, /^A unit case must not start .*$/);
          // Every refusal was caught, and no case is known for any.
          assert.deepEqual(
            fs
              .readFileSync(pipe, "utf8")
              .split("\n")
              .filter(Boolean)
              .map((line) => JSON.parse(line) as UnitWorkerPool.Report)
              .map(({ type, ...rest }) => {
                assert.equal(type, "refused");
                assert.deepEqual(Object.keys(rest), ["deed", "stack"]);
                const { deed, stack } = rest as { deed: string; stack: string };
                assert.match(stack, /^Error: A unit case must not start .*\n/);
                return `A unit case must not ${deed}`;
              }),
            messages,
          );
        } finally {
          await thread.terminate();
        }
      } finally {
        setEnvironmentData(CHANNEL, undefined);
        fs.closeSync(descriptor);
      }
    });
  ledger.throwIfFailed("a thread started a process, or did so unheard");

  const observe = createCaseSensitivityObservations({
    platform: "win32",
    readdir: () => [],
  });
  assert.equal(observe("C:\\work\\empty"), false);
  const third = enter("test_third");
  const query = ["file", "queryCaseSensitiveInfo", "C:\\work"];
  target.spawnSync("fsutil.exe", query);
  assert.deepEqual(third(), []);
  const others: [string, string[]][] = [
    ["fsutil", query],
    ["fsutil.exe", ["volume", ...query.slice(1)]],
    ["fsutil.exe", ["file", "setCaseSensitiveInfo", "C:\\work"]],
    ["fsutil.exe", query.slice(0, 2)],
    ["fsutil.exe", [...query, "enable"]],
  ];
  for (const [file, args] of others)
    ledger.row([file, ...args].join(" "), () =>
      assert.throws(
        () => target.spawnSync(file, args),
        /start fsutil.*: test_third$/,
      ),
    );
  ledger.throwIfFailed("another query passed as the case policy one");
  assert.deepEqual(
    third(),
    others.map(([file, args]) => ["start", file, ...args].join(" ")),
  );
  assert.deepEqual(strays, []);
}

/** Names the descriptor a thread's guard reports to, in place of the pipe. */
const CHANNEL = "ttsc-unit-channel";
