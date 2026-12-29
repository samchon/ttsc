import assert from "node:assert/strict";

import { TtscBenchmarkPerformanceReleaseTree as Tree } from "../../../../../benchmarks/performance/src/TtscBenchmarkPerformanceReleaseTree.ts";

/**
 * Verifies a benchmark command that runs too long ends with all it started. A
 * survivor kept its processor time and wrote into folders that were deleted.
 *
 * 1. On POSIX, end a command whose child and grandchild still run, beside an
 *    unrelated process with a child of its own.
 * 2. Let one of them be gone when it is killed, and refuse the command itself.
 * 3. On Windows, end the tree with one program, and fall back to the command when
 *    that program fails.
 *
 * @evidence contracts/testing.md#behavioral-verification The function that a failed run and a refused watch stop call decides from the system's process table and returns whether the command was killed.
 * @evidence contracts/testing.md#independent-expectations The table and the ids are written out by hand, so the killed processes follow from it. taskkill documents /T for the tree and /F for force.
 * @evidence contracts/testing.md#distinguishing-cases The grandchild separates a tree from the direct children, and its line comes before the one of its parent. The unrelated family must survive. A refused command reports false although its descendants ended.
 * @evidence contracts/testing.md#execution-ownership The system is supplied by the case. No process is listed, started or killed.
 */
export function test_benchmark_release_ends_every_process_of_a_failed_command(): void {
  const end = (options: {
    platform: NodeJS.Platform;
    status?: number;
    refused?: boolean;
  }) => {
    const deeds: string[] = [];
    const killed = Tree.end(
      {
        pid: 10,
        kill: (signal) => {
          deeds.push(`command ${signal}`);
          return options.refused !== true;
        },
      },
      {
        platform: options.platform,
        run: (command, args) => {
          deeds.push([command, ...args].join(" "));
          return {
            status: options.status ?? 0,
            stdout:
              "    1     0\n  300    20\n   10     1\n   20    10\n   21    10\n   77     1\n   78    77\n",
          };
        },
        kill: (pid) => {
          deeds.push(`kill ${pid}`);
          if (pid === 20) throw new Error("no such process");
        },
      },
    );
    return { deeds, killed };
  };
  for (const refused of [false, true])
    assert.deepEqual(
      end({ platform: "linux", refused }),
      {
        deeds: [
          "ps -A -o pid= -o ppid=",
          "command SIGKILL",
          "kill 20",
          "kill 21",
          "kill 300",
        ],
        killed: !refused,
      },
      "a descendant of the failed command survived",
    );
  assert.deepEqual(end({ platform: "win32" }), {
    deeds: ["taskkill /PID 10 /T /F"],
    killed: true,
  });
  assert.deepEqual(end({ platform: "win32", status: 128 }), {
    deeds: ["taskkill /PID 10 /T /F", "command SIGKILL"],
    killed: true,
  });

  // A cyclic or self-parented process table must terminate and kill each
  // unique descendant once instead of looping forever.
  const cyclicDeeds: string[] = [];
  const cyclicKilled = Tree.end(
    {
      pid: 10,
      kill: (signal) => {
        cyclicDeeds.push(`command ${signal}`);
        return true;
      },
    },
    {
      platform: "linux",
      run: () => ({
        status: 0,
        stdout: "10 10\n20 10\n30 20\n20 30\n21 21\n21 10\n",
      }),
      kill: (pid) => {
        cyclicDeeds.push(`kill ${pid}`);
      },
    },
  );
  assert.deepEqual(
    { deeds: cyclicDeeds, killed: cyclicKilled },
    {
      deeds: ["command SIGKILL", "kill 20", "kill 21", "kill 30"],
      killed: true,
    },
  );
}
