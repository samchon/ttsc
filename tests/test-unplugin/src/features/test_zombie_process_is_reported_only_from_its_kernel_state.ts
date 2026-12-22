import assert from "node:assert/strict";

import { isZombieProcess } from "../../../../packages/unplugin/src/core/transform/utils/isZombieProcess";

/**
 * Verifies the shared-compile, session and watch-probe owners recognize an
 * exited process its parent never collected, and never a running one.
 *
 * Signal zero reaches a zombie, so these owners counted it alive and never
 * reclaimed its locks or directories under a parent that never collects, such
 * as a container's PID 1 that is not an init (samchon/ttsc#1733).
 *
 * 1. Assert this running process is not a zombie on any platform.
 * 2. Supply the status text of an exited process whose last thread is left, and
 *    assert it is recognized.
 * 3. Supply a running process, a zombie leader whose other threads run, text
 *    without a thread count and an unreadable status, and assert none is one.
 *
 * @evidence contracts/testing.md#behavioral-verification isZombieProcess answers for the current process through the kernel and for supplied status texts.
 * @evidence contracts/testing.md#independent-expectations The rows are the State and Threads fields proc_pid_status(5) defines, and an exit is proven only by state Z or X on the last thread.
 * @evidence contracts/testing.md#distinguishing-cases Exited states contrast with a sleeping process, a zombie leader with live threads, an incomplete text and an unreadable one. A process named like a state does not decide.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. No process runs.
 */
export function test_zombie_process_is_reported_only_from_its_kernel_state(): void {
  assert.equal(isZombieProcess(process.pid), false);

  const status = (state: string, threads: string): string =>
    `Name:\tZ (zombie)\nUmask:\t0022\nState:\t${state}\nPid:\t7\n${threads}SigQ:\t0/1\n`;
  for (const [name, expected, text] of [
    ["exited", true, status("Z (zombie)", "Threads:\t1\n")],
    ["dead", true, status("X (dead)", "Threads:\t1\n")],
    ["sleeping", false, status("S (sleeping)", "Threads:\t1\n")],
    ["live threads", false, status("Z (zombie)", "Threads:\t2\n")],
    ["no thread count", false, status("Z (zombie)", "")],
  ] as const)
    assert.equal(
      isZombieProcess(7, (pid) => {
        assert.equal(pid, 7);
        return text;
      }),
      expected,
      name,
    );
  assert.equal(
    isZombieProcess(7, () => {
      throw new Error("unreadable");
    }),
    false,
    "an unreadable status leaves the caller's answer standing",
  );
}
