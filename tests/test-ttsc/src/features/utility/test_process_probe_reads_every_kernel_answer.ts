import assert from "node:assert/strict";

import { isProcessRunning } from "../../../../utils/src/isProcessRunning";

/**
 * Verifies a process counts as ended only when the kernel says so, because a
 * wrong "ended" deletes the folder of a live run and a wrong "running" keeps
 * every abandoned one.
 *
 * 1. Judge each answer to signal zero on each system.
 * 2. Judge each state and thread count that Linux reports for a process that
 *    accepts the signal.
 * 3. Let the status vanish and let its read fail otherwise.
 *
 * @evidence contracts/testing.md#behavioral-verification The probe itself is called with the kernel's answers as input.
 * @evidence contracts/testing.md#independent-expectations kill(2) defines ESRCH and EPERM, and proc(5) defines the State and Threads lines; the status texts copy its layout.
 * @evidence contracts/testing.md#distinguishing-cases A refused, an absent and an accepted signal, a sleeping process, a zombie with and without other threads, a dead one, a vanished status and an unreadable one differ. Only Linux reads a status.
 * @evidence contracts/testing.md#execution-ownership An in-process unit; no process is probed or started.
 */
export function test_process_probe_reads_every_kernel_answer(): void {
  const pid = 4242;
  const failure = (code: string): Error =>
    Object.assign(new Error(code), { code });
  const judge = (
    platform: NodeJS.Platform,
    signal: string | undefined,
    status: string | Error = failure("UNREAD"),
  ): boolean =>
    isProcessRunning(pid, {
      platform,
      probe: (probed) => {
        assert.equal(probed, pid);
        if (signal !== undefined) throw failure(signal);
      },
      readStatus: (probed) => {
        assert.equal(probed, pid);
        if (typeof status !== "string") throw status;
        return status;
      },
    });
  const status = (state: string, threads: number): string =>
    `Name:\tnode\nUmask:\t0022\nState:\t${state}\nTgid:\t4242\nThreads:\t${threads}\nSigQ:\t0/1\n`;

  for (const platform of ["darwin", "linux", "win32"] as const) {
    assert.equal(judge(platform, "ESRCH"), false, platform);
    assert.equal(judge(platform, "EPERM"), true, platform);
  }
  assert.equal(judge("darwin", undefined), true);
  assert.equal(judge("win32", undefined), true);

  for (const [state, threads, running] of [
    ["R (running)", 1, true],
    ["S (sleeping)", 11, true],
    ["T (stopped)", 1, true],
    ["Z (zombie)", 1, false],
    ["Z (zombie)", 2, true],
    ["X (dead)", 1, false],
  ] as const)
    assert.equal(
      judge("linux", undefined, status(state, threads)),
      running,
      `${state} with ${threads} threads`,
    );
  assert.equal(judge("linux", undefined, failure("ENOENT")), false);
  assert.throws(() => judge("linux", undefined, failure("EACCES")), /EACCES/);
}
