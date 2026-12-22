import assert from "node:assert/strict";
import type { spawnSync } from "node:child_process";

import { HostProcessStart } from "../../../../../packages/ttsc/src/compiler/internal/HostProcessStart";
import { spawnSyncPiped } from "../../../../../packages/ttsc/src/internal/spawnSyncPiped";

/**
 * Verifies no resident host starts while a command is read through pipes.
 *
 * On Windows such a host would receive the pipes, and the command's thread would
 * wait for the end of the host (samchon/ttsc#2880).
 *
 * 1. Run a command: the lock of the host starts is taken during the whole command
 *    and free afterwards, and the command's own result comes back.
 * 2. Run one that throws: the lock is free again.
 *
 * @evidence contracts/testing.md#behavioral-verification The shipped function runs a recorded start in place of Node's.
 * @evidence contracts/testing.md#independent-expectations The lock is read from the shared memory that host starts take.
 * @evidence contracts/testing.md#distinguishing-cases A command that returns and one that throws stand beside each other.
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
  assert.deepEqual(seen, [["probe", ["-x"], options, 1]]);
  assert.equal(Atomics.load(lock, 0), 0);

  assert.throws(
    () =>
      spawnSyncPiped("probe", [], options, (() => {
        throw new Error("refused");
      }) as unknown as typeof spawnSync),
    /refused/,
  );
  assert.equal(Atomics.load(lock, 0), 0);
}
