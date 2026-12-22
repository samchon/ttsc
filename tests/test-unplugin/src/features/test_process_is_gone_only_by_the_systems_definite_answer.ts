import assert from "node:assert/strict";

import { isProcessGone } from "../../../../packages/unplugin/src/core/transform/utils/isProcessGone";

/**
 * Verifies the one rule that lets a lock, a partial write or a directory of
 * another process be reclaimed: its owner is gone only by a definite answer.
 *
 * A wrong "gone" takes a live owner's storage. Signal zero also reaches a
 * zombie, so an owner under a parent that never collects was kept forever
 * (samchon/ttsc#1733).
 *
 * 1. Ask about this process and about an id above every system's limit.
 * 2. Supply every answer of signal zero on each platform.
 * 3. Supply every kind of Linux status text.
 *
 * @evidence contracts/testing.md#behavioral-verification isProcessGone answers from the real system for two ids and from a supplied one for the table.
 * @evidence contracts/testing.md#independent-expectations ESRCH is the only errno for an absent process, and proc_pid_status(5) defines the State and Threads fields. The expected column is written by hand.
 * @evidence contracts/testing.md#distinguishing-cases ESRCH contrasts with EPERM, another error and an error without a code. Exited states contrast with a sleeping process, a zombie leader with live threads, an incomplete text and an unreadable one. Invalid ids ask the system nothing.
 * @evidence contracts/testing.md#execution-ownership One in-process unit that covers all platforms on every system. No process runs.
 */
export function test_process_is_gone_only_by_the_systems_definite_answer(): void {
  assert.equal(isProcessGone(process.pid), false);
  assert.equal(isProcessGone(0x7fffffff), true);

  const status = (state: string, threads: string): string =>
    `Name:\tZ (zombie)\nUmask:\t0022\nState:\t${state}\nPid:\t7\n${threads}SigQ:\t0/1\n`;
  const error = (code?: string) => () => {
    throw Object.assign(
      new Error("signal"),
      code === undefined ? {} : { code },
    );
  };
  const found = (): void => undefined;
  const zombie = status("Z (zombie)", "Threads:\t1\n");
  for (const [name, gone, platform, signal, text] of [
    ["absent", true, "linux", error("ESRCH"), undefined],
    ["absent on Windows", true, "win32", error("ESRCH"), undefined],
    ["another user's", false, "linux", error("EPERM"), undefined],
    ["unknown error", false, "win32", error("EACCES"), undefined],
    ["error without a code", false, "darwin", error(), undefined],
    ["exited", true, "linux", found, zombie],
    ["dead", true, "linux", found, status("X (dead)", "Threads:\t1\n")],
    ["asleep", false, "linux", found, status("S (sleeping)", "Threads:\t1\n")],
    ["threads", false, "linux", found, status("Z (zombie)", "Threads:\t2\n")],
    ["incomplete", false, "linux", found, status("Z (zombie)", "")],
    ["unreadable", false, "linux", found, undefined],
    ["no status on macOS", false, "darwin", found, zombie],
    ["no status on Windows", false, "win32", found, zombie],
  ] as const) {
    const answer = isProcessGone(7, {
      platform,
      signal: (pid) => {
        assert.equal(pid, 7);
        signal();
      },
      status: (pid) => {
        assert.equal(pid, 7);
        if (text === undefined) throw new Error("unreadable");
        return text;
      },
    });
    assert.equal(answer, gone, name);
  }

  for (const invalid of [0, -1, 1.5, Number.NaN, 2 ** 53])
    assert.equal(
      isProcessGone(invalid, {
        platform: "linux",
        signal: () => assert.fail("an invalid id is never signalled"),
        status: () => assert.fail("an invalid id has no status"),
      }),
      false,
      String(invalid),
    );
}
