import assert from "node:assert/strict";
import type childProcess from "node:child_process";
import { Worker } from "node:worker_threads";

import { guardUnitProcesses } from "../../../../utils/src/internal/guardUnitProcesses";

/**
 * Verifies no unit case can start a process, however it asks and even when the
 * product swallows the error.
 *
 * 1. Guard a module object of its own, call each start with and without arguments,
 *    and require a refusal that names the case and the command.
 * 2. Require the refusals of the open case only, and nothing of an earlier one.
 * 3. Start a program in a worker thread through both module systems, and require
 *    the same refusal there.
 *
 * @evidence contracts/testing.md#behavioral-verification The guard replaces the functions of an object the case supplies, and the case calls them as a product would.
 * @evidence contracts/testing.md#independent-expectations Node's documentation names the seven functions; its asynchronous ones build a ChildProcess and call its spawn method with the file and argv, whose first entry is the program itself.
 * @evidence contracts/testing.md#distinguishing-cases Four entry points, options in place of arguments, a second case and a thread that inherits the guard differ. The installation in this thread proves itself before the first case.
 * @evidence contracts/testing.md#execution-ownership An in-process unit. Its one worker thread is no process and starts none.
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
  const enter = guardUnitProcesses(target as unknown as typeof childProcess);

  const first = enter("test_first");
  const refuses = (run: () => unknown, command: string): void =>
    assert.throws(run, {
      message: `A unit case must not start a process: test_first ran ${command}`,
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
  const commands = [
    "go env -json",
    "git",
    "tsc -p .",
    `${process.execPath} -e `,
    "ttsc",
  ];
  assert.deepEqual(first(), commands);

  const second = enter("test_second");
  assert.deepEqual(second(), []);
  assert.throws(() => target.spawnSync("go"), /test_second ran go$/);
  assert.deepEqual(second(), ["go"]);
  assert.deepEqual(first(), commands);

  const thread = new Worker(
    `(async () => {
      const refusals = [];
      for (const owner of [require("node:child_process"), await import("node:child_process")])
        for (const start of ["exec", "execFile", "execFileSync", "execSync", "fork", "spawn", "spawnSync"])
          try {
            owner[start]("ttsc-unit-guard");
          } catch (error) {
            refusals.push(error.message.startsWith("A unit case must not start a process"));
          }
      require("node:worker_threads").parentPort.postMessage(refusals);
    })()`,
    { eval: true },
  );
  assert.deepEqual(
    await new Promise((resolve, reject) => {
      thread.once("message", resolve);
      thread.once("error", reject);
    }),
    Array(14).fill(true),
  );
  await thread.terminate();
}
