import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import type childProcess from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { Worker } from "node:worker_threads";

import { createCaseSensitivityObservations } from "../../../../../packages/ttsc/src/internal/pathIdentity/createCaseSensitivityObservations";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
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
 *    The runner hears of a refusal as it happens.
 * 3. Start a program through both module systems in a thread that evaluates its
 *    source, which skips `--import`, in one that loads a file, and in one with
 *    flags of its own.
 * 4. Let the product's own observation ask about an empty Windows directory in
 *    this guarded thread, and require the policy of a new directory. Change
 *    each word of the query and require the refusal.
 *
 * @evidence contracts/testing.md#behavioral-verification The guard replaces the functions of an object the case supplies, and the case calls them as a product would.
 * @evidence contracts/testing.md#independent-expectations Node's documentation names the seven functions; its asynchronous ones build a ChildProcess and call its spawn method with the file and argv, whose first entry is the program itself.
 * @evidence contracts/testing.md#distinguishing-cases Four entry points, options in place of arguments, a second case and a thread that inherits the guard differ. The case policy query differs from its neighbors by one word. The installation in this thread proves itself before the first case.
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
  const { enter, refuse } = createUnitRefusals();
  guardUnitProcesses(
    target as unknown as typeof childProcess,
    answerDirectoryCaseQuery,
    refuse,
  );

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
  const commands = [
    "go env -json",
    "git",
    "tsc -p .",
    `${process.execPath} -e `,
    "ttsc",
  ].map((command) => `start ${command}`);
  assert.deepEqual(first(), commands);

  let heard = 0;
  const second = enter("test_second", () => heard++);
  assert.deepEqual([second(), heard], [[], 0]);
  assert.throws(() => target.spawnSync("go"), /start go: test_second$/);
  assert.equal(heard, 1);
  assert.deepEqual(second(), ["start go"]);
  assert.deepEqual(first(), commands);

  const source = `(async () => {
      const refusals = [];
      for (const owner of [require("node:child_process"), await import("node:child_process")])
        for (const start of ["exec", "execFile", "execFileSync", "execSync", "fork", "spawn", "spawnSync"])
          try {
            owner[start]("ttsc-unit-guard");
          } catch (error) {
            refusals.push(error.message.startsWith("A unit case must not start "));
          }
      require("node:worker_threads").parentPort.postMessage(refusals);
    })()`;
  const file = path.join(TestProject.tmpdir("ttsc-unit-guard-"), "thread.cjs");
  fs.writeFileSync(file, source);
  const ledger = new TestFailureLedger();
  for (const [name, start] of [
    ["evaluated source", () => new Worker(source, { eval: true })],
    ["a file", () => new Worker(file)],
    ["flags of its own", () => new Worker(file, { execArgv: [] })],
  ] as const)
    await ledger.rowAsync(name, async () => {
      const thread = start();
      try {
        assert.deepEqual(
          await new Promise((resolve, reject) => {
            thread.once("message", resolve);
            thread.once("error", reject);
          }),
          Array(14).fill(true),
        );
      } finally {
        await thread.terminate();
      }
    });
  ledger.throwIfFailed("a thread started a process");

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
}
