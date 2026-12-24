import assert from "node:assert/strict";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import vm from "node:vm";
import type { WorkerOptions } from "node:worker_threads";

import { ProcessTree } from "../../../../../packages/ttsc/src/launcher/internal/runtime/ProcessTree";

/**
 * Verifies a background worker is started, stopped and ended with its owner by
 * exactly the grouping each platform has.
 *
 * A worker runs the compiler as its own child. A stop that reaches only the
 * worker, or a worker that outlives a killed launcher, leaves a compiler
 * writing into a run directory that is being removed (#2043).
 *
 * 1. Start a worker on each platform and read the exact request.
 * 2. Stop running, ended and unstarted workers, with a group that accepts and one
 *    that refuses the signal, and settle only when the worker closed. The signal
 *    is the one that no preload of the program can handle.
 * 3. Follow an owner on each platform, with a thread that starts, fails and cannot
 *    start, and run the watcher's own script against an owner that stays, one
 *    that is gone and one that goes later.
 *
 * @evidence contracts/testing.md#behavioral-verification The production namespace composes every request and the watcher script it hands over is executed as it is.
 * @evidence contracts/testing.md#independent-expectations Requests and signals are written out: a POSIX group is its leader's negated pid, and Windows has no group to signal.
 * @evidence contracts/testing.md#distinguishing-cases Three platforms, a refused group, a child without a pid, an exit code, an ending signal, a present, absent and disappearing owner are separate rows.
 * @evidence contracts/testing.md#execution-ownership The operating system is passed in, so no process or thread starts and no state outlives the case.
 */
export async function test_processtree_ends_a_worker_with_everything_it_runs(): Promise<void> {
  for (const platform of ["linux", "darwin", "win32"] as const) {
    const posix = platform !== "win32";
    const requests: [string, readonly string[], SpawnOptions][] = [];
    const signals: [number, NodeJS.Signals][] = [];
    let refused = false;
    const system: ProcessTree.System = {
      platform,
      spawn: (command, args, options) => {
        requests.push([command, args, options]);
        return child(41);
      },
      kill: (pid, signal) => {
        if (refused) throw new Error("ESRCH");
        signals.push([pid, signal]);
      },
    };

    const worker = ProcessTree.spawn(
      "/node",
      ["worker.js", "a b"],
      { cwd: "/project", stdio: "ignore" },
      system,
    ) as Child;
    assert.deepEqual(requests, [
      [
        "/node",
        ["worker.js", "a b"],
        { cwd: "/project", stdio: "ignore", detached: posix },
      ],
    ]);

    // The promise follows the close, not the signal.
    let settled = false;
    const stopped = ProcessTree.stop(worker, system).then(() => {
      settled = true;
    });
    // A preload of the program can handle every signal but this one.
    assert.deepEqual(signals, posix ? [[-41, "SIGKILL"]] : []);
    assert.deepEqual(worker.kills, posix ? [] : ["SIGKILL"]);
    await Promise.resolve();
    assert.equal(settled, false);
    worker.emit("close", null, "SIGKILL");
    await stopped;

    // A group that refuses the signal, or a child that never got a pid.
    refused = true;
    for (const alone of [child(42), child(undefined)]) {
      ProcessTree.killSync(alone, system);
      assert.deepEqual(alone.kills, ["SIGKILL"]);
    }
    refused = false;
    signals.length = 0;

    // An ended child's pid may belong to someone else by now.
    for (const ended of [
      Object.assign(child(43), { exitCode: 0 }),
      Object.assign(child(44), { signalCode: "SIGKILL" as const }),
    ]) {
      ProcessTree.killSync(ended, system);
      await ProcessTree.stop(ended, system);
      assert.deepEqual(ended.kills, []);
      assert.equal(ended.listenerCount("close"), 0);
    }
    assert.deepEqual(signals, []);

    const watchers: { script: string; options: WorkerOptions }[] = [];
    let released = 0;
    const errors = new EventEmitter();
    ProcessTree.followOwner(7, platform, (script, options) => {
      watchers.push({ script, options });
      return Object.assign(errors, {
        unref: () => {
          released++;
        },
      }) as never;
    });
    if (!posix) {
      assert.deepEqual(watchers, [], "the job object ends the tree");
      continue;
    }
    assert.equal(released, 1, "the watcher keeps no process alive");
    // An unheard error event would throw here.
    errors.emit("error", new Error("the thread failed"));
    ProcessTree.followOwner(7, platform, () => {
      throw new Error("no thread");
    });
    const [{ script, options }] = watchers as [(typeof watchers)[0]];
    assert.deepEqual(options, {
      env: {},
      eval: true,
      execArgv: [],
      workerData: { owner: 7, interval: 100 },
    });

    const follow = (parent: number, group: boolean) => {
      const ends: [number, string][] = [];
      let check: (() => void) | undefined;
      const process = {
        pid: 50,
        ppid: parent,
        getBuiltinModule: (name: string) => {
          assert.equal(name, "node:worker_threads");
          return { workerData: options.workerData };
        },
        kill: (pid: number, signal: string) => {
          if (pid < 0 && !group) throw new Error("ESRCH");
          ends.push([pid, signal]);
        },
      };
      vm.runInNewContext(script, {
        process,
        setInterval: (callback: () => void, interval: number) => {
          assert.equal(interval, 100);
          check = callback;
        },
      });
      return { ends, process, check: () => check!() };
    };
    const following = follow(7, true);
    following.check();
    assert.deepEqual(following.ends, [], "a running owner ends nothing");
    following.process.ppid = 1;
    following.check();
    assert.deepEqual(following.ends, [[-50, "SIGKILL"]]);
    assert.deepEqual(
      follow(1, true).ends,
      [[-50, "SIGKILL"]],
      "an owner already gone ends the worker at once",
    );
    assert.deepEqual(follow(1, false).ends, [[50, "SIGKILL"]]);
  }
}

type Child = ChildProcess & { kills: unknown[] };

/** A running child as Node hands it over. */
function child(pid: number | undefined): Child {
  const made = Object.assign(new EventEmitter(), {
    pid,
    exitCode: null,
    signalCode: null,
    kills: [] as unknown[],
    kill: (signal?: unknown) => {
      made.kills.push(signal);
      return true;
    },
  });
  return made as unknown as Child;
}
