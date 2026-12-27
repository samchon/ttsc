import assert from "node:assert/strict";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { Worker, type WorkerOptions } from "node:worker_threads";

import { OwnedSynchronousProcess } from "../../../../../packages/ttsc/src/internal/OwnedSynchronousProcess";
import { startGoBuildCacheHeartbeat } from "../../../../../packages/ttsc/src/plugin/internal/source/startGoBuildCacheHeartbeat";
import { TestProject } from "../../../../utils/src/TestProject";
import { waitFor } from "../../../../utils/src/internal/waitFor";

/**
 * Verifies a Go build's cache record stays fresh as long as the build runs,
 * from a worker or from the child that replaces a denied one, and no longer.
 *
 * Without the heartbeat a build of more than an hour loses its lease and
 * another process prunes the objects it still reads. A heartbeat that outlives
 * its build keeps a dead lease and disables pruning.
 *
 * 1. Refresh a record from a real worker, stop it and join its end.
 * 2. Refuse the worker in each way Node can, and require the exact child request
 *    for each answer of that child: ready, never ready, not started, failed.
 * 3. Run the requested script against each state of its parent and its record.
 *
 * @evidence contracts/testing.md#behavioral-verification The production start runs a real worker, then supplied workers and children; the script is taken from the production request and executed in process.
 * @evidence contracts/testing.md#independent-expectations Modification times, the acknowledgment file and the task's own retirement set show each outcome; the authored parent and record states decide whether a refresh or an end is due.
 * @evidence contracts/testing.md#distinguishing-cases A denied, a failing and a silent worker each reach the child; a ready, silent, unstarted, throwing and unkillable child differ in one answer; the script meets a running, ended and replaced parent and an active, complete, removed and half-written record.
 * @evidence contracts/testing.md#execution-ownership The test owns its records and joins its one worker thread; every child is supplied, so no process starts.
 */
export async function test_go_build_cache_heartbeat_starts_and_ends_with_its_task(): Promise<void> {
  const root = TestProject.tmpdir("ttsc-heartbeat-");
  const past = new Date(1_000);
  const create = (name: string, text = '{"status":"active"}'): string => {
    const file = path.join(root, name);
    fs.writeFileSync(file, text);
    fs.utimesSync(file, past, past);
    return file;
  };
  const refreshed = (file: string): boolean =>
    fs.statSync(file).mtimeMs > past.getTime();
  /** Start under an owner that joins the retirements. */
  const start = (
    ...args: Parameters<typeof startGoBuildCacheHeartbeat>
  ): {
    heartbeat: ReturnType<typeof startGoBuildCacheHeartbeat>;
    retirements: Set<Promise<unknown>>;
    stop: () => void;
  } => {
    const retirements = new Set<Promise<unknown>>();
    const scope = { cancel: new SharedArrayBuffer(4), retirements };
    const heartbeat = OwnedSynchronousProcess.run(scope, () =>
      startGoBuildCacheHeartbeat(...args),
    );
    return {
      heartbeat,
      retirements,
      stop: () => OwnedSynchronousProcess.run(scope, () => heartbeat!.stop()),
    };
  };
  const rejected = async (
    retirements: ReadonlySet<Promise<unknown>>,
  ): Promise<unknown[]> =>
    (await Promise.allSettled(retirements)).flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );

  // 1. The worker. Its first start waits for the thread, not for the interval.
  const threaded = create("worker.json");
  let real: Worker | undefined;
  const working = start(threaded, 5_000, {
    worker: (script, options) => {
      // A preload of the program must not run again for every build.
      assert.deepEqual([options.execArgv, options.env], [[], {}]);
      return (real = new Worker(script, {
        ...options,
        workerData: { ...options.workerData, interval: 5 },
      }));
    },
    child: () => assert.fail("a working worker needs no child"),
  });
  assert.ok(working.heartbeat !== undefined);
  await waitFor(() => refreshed(threaded), "the worker's refresh");
  working.stop();
  assert.ok(working.retirements.size !== 0);
  assert.deepEqual(await rejected(working.retirements), []);
  // The joined thread has exited, so no timer of it is left to refresh.
  assert.equal(real!.threadId, -1, "a stopped worker ends");

  // 2. The child that replaces it.
  class Child extends EventEmitter {
    killed = 0;
    unreferenced = 0;
    constructor(
      readonly pid: number | undefined,
      readonly refusal?: Error,
    ) {
      super();
    }
    kill(): boolean {
      ++this.killed;
      this.emit("close");
      if (this.refusal !== undefined) throw this.refusal;
      return true;
    }
    unref(): void {
      ++this.unreferenced;
    }
  }
  class Thread extends EventEmitter {
    terminated = 0;
    terminate(): Promise<number> {
      ++this.terminated;
      this.emit("exit");
      return Promise.resolve(1);
    }
    unref(): void {}
  }
  const denied = (): never => {
    throw Object.assign(new Error("denied"), { code: "ERR_ACCESS_DENIED" });
  };
  const requests: [string, readonly string[], SpawnOptions][] = [];
  const childOf =
    (child: Child, answer: (ready: string) => void) =>
    (
      command: string,
      args: readonly string[],
      options: SpawnOptions,
    ): ChildProcess => {
      requests.push([command, args, options]);
      answer(args[5]!);
      return child as unknown as ChildProcess;
    };
  const acknowledge = (ready: string): void =>
    fs.writeFileSync(ready, "ready", { flag: "wx" });
  const file = create("child.json");
  const leftovers = (): string[] =>
    fs.readdirSync(root).filter((name) => name.includes(".heartbeat-"));

  const thread = new Thread();
  let control: Int32Array | undefined;
  for (const [name, worker] of [
    ["denied worker", denied],
    [
      "silent worker",
      (_script: string, { workerData }: WorkerOptions) => {
        control = new Int32Array(workerData.control);
        return thread as unknown as Worker;
      },
    ],
  ] as const) {
    const child = new Child(7);
    const started = start(file, 20, {
      worker,
      child: childOf(child, acknowledge),
    });
    assert.ok(started.heartbeat !== undefined, name);
    assert.deepEqual(leftovers(), [], name);
    assert.deepEqual([child.killed, child.unreferenced], [0, 0], name);
    started.stop();
    assert.equal(child.killed, 1, name);
    assert.deepEqual(await rejected(started.retirements), [], name);
  }
  assert.equal(thread.terminated, 1, "a silent worker is stopped");
  // The cell ends a worker that wakes up before its termination arrives.
  assert.equal(control?.[0], 2);
  const [command, args, options] = requests[0]!;
  assert.equal(command, process.execPath);
  assert.equal(args.length, 6);
  assert.deepEqual(
    [args[0], ...args.slice(2, 5)],
    ["-e", file, "20", String(process.pid)],
  );
  assert.ok(args[5]!.startsWith(`${file}.heartbeat-`), args[5]);
  // An IPC channel or a pipe would take another high descriptor.
  assert.deepEqual(options, { stdio: [0, 1, 2], windowsHide: true });

  const silent = new Child(7);
  const unstarted = new Child(undefined);
  for (const [name, child, answer, kills] of [
    ["never ready", silent, () => undefined, 1],
    ["not started", unstarted, () => undefined, 0],
    ["refused spawn", new Child(7), denied, 0],
  ] as const) {
    const begun = start(file, 20, {
      worker: denied,
      child: childOf(child, answer),
    });
    assert.equal(begun.heartbeat, undefined, name);
    assert.equal(child.killed, kills, name);
    assert.deepEqual(leftovers(), [], name);
    if (child === unstarted) {
      // Node reports a failed start later; it is no failure of the owner.
      child.emit("error", new Error("ENOENT"));
      child.emit("close");
    }
    assert.deepEqual(await rejected(begun.retirements), [], name);
  }

  // Its missing id must not be signalled, whatever fails next: the system reads
  // it as the process group of the caller.
  const refused = new Child(undefined);
  refused.unref = () => {
    throw new Error("unref refused");
  };
  assert.equal(
    startGoBuildCacheHeartbeat(file, 20, {
      worker: denied,
      child: childOf(refused, () => undefined),
    }),
    undefined,
  );
  assert.equal(refused.killed, 0, "a child that never started was signalled");

  // A launched child whose control or termination fails reaches the owner.
  const refusal = new Error("kill refused");
  const stubborn = start(file, 20, {
    worker: denied,
    child: childOf(new Child(7, refusal), acknowledge),
  });
  stubborn.stop();
  assert.deepEqual(await rejected(stubborn.retirements), [refusal]);
  const broken = new Child(7);
  const failing = start(file, 20, {
    worker: denied,
    child: childOf(broken, acknowledge),
  });
  const lost = new Error("control lost");
  broken.emit("error", lost);
  broken.emit("close");
  assert.deepEqual(await rejected(failing.retirements), [lost]);

  // Without an owner nothing may keep the process alive.
  const free = new Child(7);
  assert.ok(
    startGoBuildCacheHeartbeat(file, undefined, {
      worker: denied,
      child: childOf(free, acknowledge),
    }) !== undefined,
  );
  assert.equal(free.unreferenced, 1);
  assert.equal(requests.at(-1)![1][3], "5000");

  // 3. The script of that request.
  const run = (
    record: string,
    parent: { ppid: number; signal: () => void },
  ): { exits: number[]; stopped: number; ready: boolean } => {
    const ready = `${record}.ready-${requests.length}`;
    const seen = { exits: [] as number[], stopped: 0, ready: false };
    let tick: (() => void) | undefined;
    const ended = new Error("process.exit");
    const evaluate = new Function(
      "require",
      "process",
      "setInterval",
      "clearInterval",
      args[1]!,
    );
    const attempt = (step: () => void): void => {
      try {
        step();
      } catch (error) {
        if (error !== ended) throw error;
      }
    };
    attempt(() =>
      evaluate(
        (name: string) => {
          assert.equal(name, "node:fs");
          return fs;
        },
        {
          // `node -e <script> <arguments>` drops the flag and the script.
          argv: [command, record, args[3], "41", ready],
          ppid: parent.ppid,
          kill: (pid: number, signal: number) => {
            assert.deepEqual([pid, signal], [41, 0]);
            parent.signal();
          },
          exit: (code: number) => {
            seen.exits.push(code);
            throw ended;
          },
        },
        (callback: () => void, interval: number) => {
          assert.equal(interval, 20);
          tick = callback;
          return "timer";
        },
        (timer: unknown) => {
          assert.equal(timer, "timer");
          ++seen.stopped;
        },
      ),
    );
    seen.ready = fs.existsSync(ready);
    fs.rmSync(ready, { force: true });
    attempt(tick!);
    return seen;
  };
  const running = { ppid: 41, signal: () => undefined };
  const gone = {
    ppid: 41,
    signal: () => {
      throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
    },
  };
  const on = { exits: [], stopped: 0, ready: true };
  const off = { exits: [0], stopped: 1, ready: true };
  for (const [name, text, parent, expected, fresh] of [
    ["active", '{"status":"active"}', running, on, true],
    ["half-written", '{"stat', running, on, false],
    ["complete", '{"status":"complete"}', running, off, false],
    ["ended-parent", '{"status":"active"}', gone, off, false],
    [
      "replaced-parent",
      '{"status":"active"}',
      { ...running, ppid: 1 },
      off,
      false,
    ],
  ] as const) {
    const record = create(`script-${name}.json`, text);
    assert.deepEqual(run(record, parent), expected, name);
    assert.equal(refreshed(record), fresh, name);
  }
  assert.deepEqual(run(path.join(root, "removed.json"), running), off);
  // It cannot acknowledge a start, so it does not stay.
  assert.deepEqual(
    run(path.join(root, "absent", "x.json"), running).exits[0],
    1,
  );
}
