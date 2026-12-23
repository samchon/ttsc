import assert from "node:assert/strict";
import type { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { HostProcessStart } from "../../../../../packages/ttsc/src/compiler/internal/HostProcessStart";
import { spawnNative } from "../../../../../packages/ttsc/src/compiler/internal/spawnNative";
import { spawnSyncPiped } from "../../../../../packages/ttsc/src/internal/spawnSyncPiped";
import { TestProject } from "../../../../utils/src/TestProject";
import { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies no resident host starts while a command is read through pipes.
 *
 * On Windows such a host would receive the pipes, and the command's thread
 * would wait for the end of the host (samchon/ttsc#2880).
 *
 * 1. Run a command: the lock of the host starts is taken during the whole command
 *    and free afterwards, and the command's own result comes back.
 * 2. Run one that hangs: it has a deadline and a signal it cannot ignore. When
 *    Node gives it up, the lock is free and the error names the command and its
 *    time; any other failure is a result.
 * 3. Run the compiler, which has no deadline: its output goes through pipes only
 *    while no other thread can start a host and the system creates one, and
 *    into files otherwise.
 * 4. Run one that throws: the lock is free again.
 *
 * @evidence contracts/testing.md#behavioral-verification The shipped functions run a recorded start in place of Node's.
 * @evidence contracts/testing.md#independent-expectations The lock is read from the shared memory that host starts take, and the options are those of Node's spawnSync.
 * @evidence contracts/testing.md#distinguishing-cases A command that returns, one stopped at the common or its own deadline, one that cannot start and one that throws stand beside each other, and the compiler runs with and without a second thread, without a descriptor for a pipe and without its program.
 * @evidence contracts/testing.md#execution-ownership In-process unit; the start is a function of the case and creates no process.
 */
export function test_piped_command_excludes_the_start_of_a_host(): void {
  const lock = HostProcessStart.lock;
  const answer = { status: 0, stdout: "yes" };
  const seen: unknown[] = [];
  const options = { encoding: "utf8" as const, windowsHide: true };
  const result = spawnSyncPiped("probe", ["-x"], options, ((
    ...request: unknown[]
  ) => {
    seen.push([...request, Atomics.load(lock, 0)]);
    return answer;
  }) as unknown as typeof spawnSync);
  assert.equal(result, answer);
  const bounds = { killSignal: "SIGKILL", timeout: 120_000 };
  assert.deepEqual(seen, [["probe", ["-x"], { ...bounds, ...options }, 1]]);
  assert.equal(Atomics.load(lock, 0), 0);

  // What Node returns for a command it stopped at the deadline, and for one it
  // could not start.
  const failed = (code: string) => ({
    error: Object.assign(new Error(`spawnSync probe ${code}`), { code }),
  });
  for (const [given, limit] of [
    [options, "120 seconds"],
    [{ ...options, timeout: 30_000 }, "30 seconds"],
  ] as const) {
    assert.throws(
      () =>
        spawnSyncPiped("probe", [], given, ((...[, , received]: unknown[]) => {
          assert.deepEqual(received, { ...bounds, ...given });
          return failed("ETIMEDOUT");
        }) as unknown as typeof spawnSync),
      {
        name: "CommandDeadlineError",
        message: `ttsc: "probe" did not answer within ${limit} and was stopped`,
      },
    );
    assert.equal(Atomics.load(lock, 0), 0);
  }
  const missing = failed("ENOENT");
  assert.equal(
    spawnSyncPiped(
      "probe",
      [],
      options,
      (() => missing) as unknown as typeof spawnSync,
    ),
    missing,
  );

  // The compiler, which can run long, with and without a second thread.
  const root = TestProject.tmpdir("ttsc-piped-");
  const program = path.join(root, "compiler.cjs");
  fs.writeFileSync(program, "");
  for (const [threads, output] of [
    [0, "pipe"],
    [1, "number"],
  ] as const) {
    const held = new Int32Array(new SharedArrayBuffer(8));
    if (threads === 1) HostProcessStart.handOn({}, held);
    const result = answerCommands(
      ({ options: { stdio, timeout } }) => {
        const [, stdout, stderr] = stdio as unknown[];
        assert.deepEqual(
          [stdout, stderr].map((to) => (to === "pipe" ? to : typeof to)),
          [output, output],
        );
        assert.equal(timeout, undefined, "a build has no deadline");
        return { stdout: "said" };
      },
      () => spawnNative(program, [], { cwd: root, pipe: true }, held),
    );
    assert.equal(result.stdout, "said");
  }
  // A system without a low descriptor creates no pipe, but still opens files.
  for (const [code, starts, said] of [
    ["EBADF", ["pipe", "number"], "said"],
    ["ENOENT", ["pipe"], ""],
  ] as const) {
    const started: string[] = [];
    const result = answerCommands(
      ({ options: { stdio } }) => {
        const [, stdout] = stdio as unknown[];
        started.push(stdout === "pipe" ? stdout : typeof stdout);
        return stdout === "pipe" ? failed(code) : { stdout: "said" };
      },
      () =>
        spawnNative(
          program,
          [],
          { cwd: root, pipe: true },
          new Int32Array(new SharedArrayBuffer(8)),
        ),
    );
    assert.deepEqual(started, starts);
    assert.equal(result.stdout, said);
    assert.equal(result.error === undefined, code === "EBADF");
  }

  assert.throws(
    () =>
      spawnSyncPiped("probe", [], options, (() => {
        throw new Error("refused");
      }) as unknown as typeof spawnSync),
    /refused/,
  );
  assert.equal(Atomics.load(lock, 0), 0);
}
