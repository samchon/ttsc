import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import { AsyncWatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/AsyncWatchTopology";
import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import type { WatchMembershipAnswer } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchMembershipAnswer";
import type { WatchTopologyWorkerProtocol } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopologyWorkerProtocol";

/**
 * Verifies that a newer edit retires only the rewrites it covers (#3267).
 * Otherwise an old timer or host reply can request an extra build.
 *
 * 1. Leave a compiler rewrite undecided. Edit another file, a project input and
 *    finally the compiler file itself.
 * 2. Deliver two old answers after a fresh question for the very same path.
 * 3. Contrast a compiler edit with a reload and run two generators together.
 * 4. Close or lose the worker while both retired and live answers are due.
 *
 * @evidence contracts/testing.md#behavioral-verification Observe requested builds, live timers and completion of the launcher's idle barrier as edits and host answers cross.
 * @evidence contracts/testing.md#independent-expectations Authored worker events, host replies and timer firings determine which files the next build will read.
 * @evidence contracts/testing.md#distinguishing-cases Compare the same compiler file with another file, project data and a config. An old answer cannot consume a later question. One delayed reload must retain both generators' backoff.
 * @evidence contracts/testing.md#execution-ownership The real AsyncWatchTopology owns rewrite decisions and shutdown. Its supplied endpoint, host answers and timer owner exercise delivery order without a thread or a clock wait.
 */
export async function test_watch_topology_retires_superseded_rewrites() {
  const file = { kind: "compiler", path: "generated.ts" } as const;
  const config = { kind: "config", path: "tsconfig.json" } as const;
  const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
  const { client, input, questions, requested, rewrite, timers, worker } =
    open();
  try {
    client.beginBuild();
    rewrite(file);
    rewrite(file);
    questions.shift()!.resolve("unknown");
    await client.whenIdle();
    assert.deepEqual(requested.splice(0), [file]);
    input({ kind: "compiler", path: "other.ts" });
    input({ kind: "project", path: file.path });
    assert.equal(timers.size, 1, "unrelated inputs lost the delayed request");
    input(file);
    assert.equal(timers.size, 0, "a direct edit left a delayed rewrite");
    assert.deepEqual(requested.splice(0), [
      { kind: "compiler", path: "other.ts" },
      { kind: "project", path: file.path },
      file,
    ]);

    rewrite(file);
    rewrite(file);
    const [older, newer] = questions.splice(0);
    let idle = false;
    const waiting = client.whenIdle().then(() => (idle = true));
    await turn();
    assert.equal(idle, false);
    input(file);
    await turn();
    assert.equal(idle, true, "idle still waits for a covered host question");
    await waiting;
    rewrite(file);
    older!.resolve("moved");
    newer!.resolve("unknown");
    await turn();
    assert.deepEqual(requested.splice(0), [file]);
    assert.equal(timers.size, 0);
    questions.shift()!.resolve("unknown");
    await client.whenIdle();
    assert.equal(timers.size, 1, "the latest rewrite still needs a decision");

    rewrite(config);
    assert.equal(timers.size, 0, "a config reload covers all compiler files");
    rewrite(config);
    input({ kind: "compiler", path: config.path });
    assert.equal(timers.size, 1, "a compiler edit cannot cover a reload");
    rewrite(file);
    worker.emit("message", {
      event: "topology",
      membershipRevision: 1,
    } satisfies WatchTopologyWorkerProtocol.Reply);
    questions.shift()!.resolve("unknown");
    await client.whenIdle();
    assert.equal(timers.size, 0);
    assert.deepEqual(requested.splice(0), [
      config,
      { kind: "compiler", path: config.path },
      "topology",
    ]);

    rewrite(config);
    rewrite(file);
    questions.shift()!.resolve("unknown");
    await client.whenIdle();
    assert.deepEqual([...timers.values()], [1_000, 1_000]);
    const [reload] = timers.keys();
    timers.delete(reload!);
    reload!();
    assert.deepEqual(requested.splice(0), [config]);
    assert.equal(timers.size, 0);
    client.endBuild();
    client.beginBuild();
    rewrite(config);
    rewrite(file);
    questions.shift()!.resolve("unknown");
    await client.whenIdle();
    assert.deepEqual([...timers.values()], [2_000, 2_000]);
    input({ kind: "plugin", path: "plugin.ts" });
    assert.equal(timers.size, 0);
    requested.length = 0;

    // A path can join the plugin's inputs while a source request waits.
    const plugin = { kind: "plugin", path: file.path } as const;
    rewrite(file);
    questions.shift()!.resolve("unknown");
    await client.whenIdle();
    rewrite(plugin);
    input(file);
    assert.equal(timers.size, 1);
    const [promoted] = timers.keys();
    timers.delete(promoted!);
    promoted!();
    assert.deepEqual(requested.splice(0), [file, plugin]);
  } finally {
    await client.close();
  }

  for (const end of ["close", "failure"] as const) {
    const watch = open();
    watch.client.beginBuild();
    watch.rewrite(file);
    watch.rewrite(file);
    watch.input(file);
    watch.rewrite(file);
    const failure = new Error("worker lost");
    if (end === "failure") {
      watch.worker.emit("error", failure);
      watch.worker.emit("exit", 1);
      await assert.rejects(watch.client.close(), failure);
      assert.deepEqual(watch.failures, [failure]);
    } else await watch.client.close();
    const [retired, live] = watch.questions;
    retired!.resolve("unknown");
    live!.resolve("moved");
    await turn();
    assert.equal(watch.timers.size, 0);
    assert.deepEqual(watch.requested, [file, file]);
  }
}

/** Acknowledge every request while the case controls host replies and time. */
function open() {
  const worker = new EventEmitter();
  const endpoint = Object.assign(worker, {
    postMessage(request: WatchTopologyWorkerProtocol.Request): void {
      queueMicrotask(() => {
        worker.emit("message", { id: request.id, ok: true });
        if (request.method === "close") worker.emit("exit", 0);
      });
    },
    async terminate() {
      worker.emit("exit", 1);
    },
  });
  const failures: unknown[] = [];
  const questions: PromiseWithResolvers<WatchMembershipAnswer>[] = [];
  const requested: (WatchInputChange | "topology")[] = [];
  const timers = new Map<() => void, number>();
  const client = new AsyncWatchTopology(
    { cwd: process.cwd(), files: [], tsconfig: "tsconfig.json" },
    {
      onError: (_location, error) => {
        throw error;
      },
      onFailure: (error) => failures.push(error),
      onInputChange: (change) => requested.push(change),
      onRepeatedRewrite: () => {
        const question = Promise.withResolvers<WatchMembershipAnswer>();
        questions.push(question);
        return question.promise;
      },
      onTopologyChange: () => requested.push("topology"),
    },
    () => endpoint,
    (run, delay) => {
      timers.set(run, delay);
      return () => void timers.delete(run);
    },
  );
  const input = (change: WatchInputChange) =>
    worker.emit("message", {
      change,
      event: "input",
      membershipRevision: client.membershipRevision,
    } satisfies WatchTopologyWorkerProtocol.Reply);
  const rewrite = (change: WatchInputChange) =>
    worker.emit("message", {
      change,
      changedAt: Number.MAX_SAFE_INTEGER,
      event: "rewrite",
    } satisfies WatchTopologyWorkerProtocol.Reply);
  return {
    client,
    failures,
    input,
    questions,
    requested,
    rewrite,
    timers,
    worker,
  };
}
