import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { HostProcessStart } from "../../../../../packages/ttsc/src/compiler/internal/HostProcessStart";
import { spawnNative } from "../../../../../packages/ttsc/src/compiler/internal/spawnNative";
import { runSynchronously } from "../../../../../packages/ttsc/src/system/process/runSynchronously";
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
 *    time; any other failure is a result. A command with files or the terminal
 *    leaves the lock free.
 * 3. Run the compiler, which has no deadline: its output goes through pipes only
 *    while no other thread can start a host and the system creates one, and
 *    into files otherwise.
 * 4. Run one that throws: the lock is free again.
 *
 * @evidence contracts/testing.md#behavioral-verification The shipped functions run a recorded start in place of Node's.
 * @evidence contracts/testing.md#independent-expectations The lock is read from the shared memory that host starts take, and the options are those of Node's spawnSync.
 * @evidence contracts/testing.md#distinguishing-cases A command that returns, one stopped at a long or a short deadline, one that cannot start and one that throws stand beside each other, each kind of output is requested, and the compiler runs with and without a second thread, without a descriptor for a pipe and without its program.
 * @evidence contracts/testing.md#execution-ownership In-process unit; the start is a function of the case and creates no process.
 */
export function test_piped_command_excludes_the_start_of_a_host(): void {
  const lock = HostProcessStart.lock;
  const answer = { status: 0, stdout: "yes" };
  const text = { encoding: "utf8", windowsHide: true } as const;
  const seen: unknown[] = [];
  const run = (
    given: Pick<runSynchronously.Options, "deadlineMs" | "output">,
    reply: () => unknown,
  ) => {
    seen.length = 0;
    return runSynchronously(
      "probe",
      ["-x"],
      { ...text, ...given, origin: "unit" },
      {
        platform: "linux",
        start: ((...request: unknown[]) => {
          seen.push([...request, Atomics.load(lock, 0)]);
          return reply();
        }) as unknown as NonNullable<runSynchronously.System["start"]>,
      },
    );
  };
  const pipes = {
    ...text,
    maxBuffer: Infinity,
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
  };
  const stopped = { killSignal: "SIGKILL", timeout: 120_000 };
  const asked = { deadlineMs: 120_000, output: "pipes" } as const;
  assert.equal(
    run(asked, () => answer),
    answer,
  );
  assert.deepEqual(seen, [["probe", ["-x"], { ...pipes, ...stopped }, 1]]);
  assert.equal(Atomics.load(lock, 0), 0);

  // What Node returns for a command it stopped at the deadline, and for one it
  // could not start.
  const failed = (code: string) => ({
    error: Object.assign(new Error(`spawnSync probe ${code}`), { code }),
  });
  for (const [deadlineMs, limit] of [
    [120_000, "120 seconds"],
    [30_000, "30 seconds"],
  ] as const) {
    assert.throws(
      () => run({ ...asked, deadlineMs }, () => failed("ETIMEDOUT")),
      {
        name: "CommandDeadlineError",
        message: `ttsc: "probe" did not answer within ${limit} and was stopped`,
      },
    );
    assert.deepEqual(seen, [
      ["probe", ["-x"], { ...pipes, ...stopped, timeout: deadlineMs }, 1],
    ]);
    assert.equal(Atomics.load(lock, 0), 0);
  }
  for (const code of ["ENOENT", "EBADF"]) {
    const failure = failed(code);
    assert.equal(
      run(asked, () => failure),
      failure,
    );
    assert.equal(seen.length, 1, "pipes have no second start");
  }

  // The other outputs hold no pipe, so a host may start meanwhile.
  const files = { stderrFd: 8, stderrPath: "e", stdoutFd: 7, stdoutPath: "o" };
  for (const [output, stdio] of [
    ["inherit", "inherit"],
    [files, ["ignore", 7, 8]],
  ] as const) {
    assert.equal(
      run({ deadlineMs: "none", output }, () => answer),
      answer,
    );
    assert.deepEqual(seen, [
      ["probe", ["-x"], { ...text, shell: false, stdio }, 0],
    ]);
  }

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
      run(asked, () => {
        throw new Error("refused");
      }),
    /refused/,
  );
  assert.equal(Atomics.load(lock, 0), 0);
}
