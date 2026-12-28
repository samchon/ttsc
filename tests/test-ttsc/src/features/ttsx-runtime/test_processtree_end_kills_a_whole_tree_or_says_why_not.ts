import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";

import { ProcessTree } from "../../../../../packages/ttsc/src/system/process/ProcessTree";
import { StartedChild } from "../../../../../packages/ttsc/src/system/process/StartedChild";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies `ProcessTree.end` reaches every process of a tree by the means of
 * its system, and returns each refusal instead of dropping it.
 *
 * A program that is no Node process keeps its children when it is killed alone.
 * They go on writing into folders that their owner removes next.
 *
 * 1. POSIX: the group of the child is killed, also when the child has ended,
 *    because the rest of the group can still run.
 * 2. POSIX without a group: the child alone is killed while it runs, and an ended
 *    one is left alone. Neither is a refusal.
 * 3. Windows: `taskkill` ends the tree while the child runs. An id without a
 *    process is no refusal. After the child ended nothing is asked, since its
 *    id can belong to another process.
 * 4. A system that refuses: the child itself is still killed, and the reason is
 *    returned.
 * 5. A child that never started has nothing to end.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual function runs over an actual StartedChild. The signals, the commands and the returned reason are compared as a whole.
 * @evidence contracts/testing.md#independent-expectations Every signal and argument is a literal. A negated id is the group of its leader on POSIX, and taskkill documents /T for the tree and /F for force.
 * @evidence contracts/testing.md#distinguishing-cases A function that skips an ended leader fails step 1, one that asks taskkill for an ended child fails step 3, and one that swallows a refusal fails step 4.
 * @evidence contracts/testing.md#execution-ownership The system is supplied, so nothing is signalled and no process starts.
 */
export function test_processtree_end_kills_a_whole_tree_or_says_why_not(): void {
  const failures = new TestFailureLedger();
  const missing = Object.assign(new Error("no such group"), { code: "ESRCH" });
  const denied = Object.assign(new Error("not permitted"), { code: "EPERM" });
  const absent = Object.assign(new Error("no command"), { code: "ENOENT" });
  const group = "kill -41 SIGKILL";
  const command = "taskkill /PID 41 /T /F";
  const root = "child SIGKILL";
  for (const [name, platform, state, answer, deeds, reason] of [
    ["1. a group", "linux", "running", 0, [group], undefined],
    ["1. a group", "darwin", "running", 0, [group], undefined],
    ["1. an ended leader", "linux", "ended", 0, [group], undefined],
    ["1. a killed leader", "linux", "killed", 0, [group], undefined],
    ["2. no group", "linux", "running", missing, [group, root], undefined],
    ["2. nothing left", "linux", "ended", missing, [group], undefined],
    ["3. a tree", "win32", "running", 0, [command], undefined],
    ["3. a gone id", "win32", "running", 128, [command], undefined],
    ["3. an ended child", "win32", "ended", 0, [], undefined],
    ["3. a killed child", "win32", "killed", 0, [], undefined],
    ["4. a group", "linux", "running", denied, [group, root], "not permitted"],
    ["4. its rest", "linux", "ended", denied, [group], "not permitted"],
    ["4. a command", "win32", "running", absent, [command, root], "no command"],
    [
      "4. a status",
      "win32",
      "running",
      1,
      [command, root],
      "taskkill /PID 41 /T /F ended with status 1",
    ],
    ["5. never started", "linux", "refused", 0, [], undefined],
    ["5. never started", "win32", "refused", 0, [], undefined],
  ] as const)
    failures.row(`${name}, ${platform}, ${state}`, () => {
      const done: string[] = [];
      const told = ProcessTree.end(
        child(state, (signal) => done.push(`child ${signal}`)),
        {
          platform,
          kill: (pid, signal) => {
            done.push(`kill ${pid} ${signal}`);
            if (typeof answer !== "number") throw answer;
          },
        },
        (program, args) => {
          done.push([program, ...args].join(" "));
          if (typeof answer !== "number") throw answer;
          return answer;
        },
      );
      assert.deepEqual([done, told?.message], [deeds, reason]);
    });
  failures.throwIfFailed("a tree was not ended, or a refusal was dropped");
}

/** A child in one state, which records the signals it receives itself. */
function child(
  state: "ended" | "killed" | "refused" | "running",
  receive: (signal: unknown) => void,
): StartedChild {
  return StartedChild.start(
    () =>
      Object.assign(new EventEmitter(), {
        exitCode: state === "ended" ? 0 : null,
        kill: (signal: unknown) => {
          receive(signal);
          return true;
        },
        pid: state === "refused" ? undefined : 41,
        signalCode: state === "killed" ? "SIGTERM" : null,
      }) as unknown as ChildProcess,
  );
}
