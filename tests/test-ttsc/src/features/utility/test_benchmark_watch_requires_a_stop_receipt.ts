import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { setImmediate as turn } from "node:timers/promises";

import { TtscBenchmarkPerformanceReleaseWatch as Watch } from "../../../../../benchmarks/performance/src/TtscBenchmarkPerformanceReleaseWatch.ts";
import { expireTimer } from "../../../../utils/src/internal/expireTimer";

/**
 * Verifies watch health through the acknowledged shutdown (#3317, #3573).
 *
 * 1. Exit cleanly without a receipt, then deliver one between exit and close.
 * 2. Vary its identity, the reported build outcome, exit code and signal.
 * 3. Fail IPC during settlement and stop, then force the shutdown deadline.
 * 4. Split a watch error across writes before stop or while draining stderr.
 *
 * @evidence contracts/testing.md#behavioral-verification The session observes stdout, sends its own IPC requests and joins the launcher through its public methods.
 * @evidence contracts/testing.md#independent-expectations Literal markers, request IDs, statuses and exit events describe each launch. AutoMovie alone may end on a failed build.
 * @evidence contracts/testing.md#distinguishing-cases A clean build and receipt can hide a watch error outside the stderr tail. A diagnostic quoting the marker is harmless. A send returning false can complete successfully under backpressure. A send returning true can still fail through its callback.
 * @evidence contracts/testing.md#execution-ownership The injected launcher owns local streams and events. The case advances the session's own poll and shutdown timers.
 */
export async function test_benchmark_watch_requires_a_stop_receipt(): Promise<void> {
  {
    const { session, end } = launch();
    const pending = session.close();
    end(0);
    await assert.rejects(
      pending,
      /missing watch stop receipt/,
      "benchmark accepted a missing stop receipt",
    );
  }

  {
    const { session, child, requests, ack } = launch();
    child.stderr.write("warning: [ttsc] watch error on src is an example\n");
    const settled = session.settle(0);
    child.emit("message", {
      id: "settle-1",
      type: "ttsc.watch.settled",
      builds: 1,
    });
    await expireTimer(2);
    await settled;
    const pending = session.close();
    assert.deepEqual(requests, [
      { id: "settle-1", type: "ttsc.watch.settle" },
      { id: "stop", type: "ttsc.watch.stop" },
    ]);
    child.emit("exit", 0, null);
    await turn();
    ack(0);
    child.emit("close", 0, null);
    await pending;
  }

  for (const late of [false, true]) {
    const { session, child, ack } = launch();
    const report = () => {
      if (late) child.stderr.write("warning\r\n");
      child.stderr.write("[ttsc] watch er");
      child.stderr.write("ror on src: EIO\n" + "x".repeat(3500));
    };
    if (!late) report();
    const pending = session.close();
    ack(0);
    child.emit("exit", 0, null);
    if (late) report();
    child.emit("close", 0, null);
    await assert.rejects(
      pending,
      /watch error on src: EIO/,
      "accepted a degraded watch session",
    );
  }

  {
    const { session, child, ack } = launch("automovie");
    const pending = session.close();
    ack(2);
    child.emit("exit", 2, null);
    child.stdout.write("[ttsc] watch build failed\n");
    child.emit("close", 2, null);
    await pending;
  }

  for (const [kind, failed, status, code, signal] of [
    ["plain", false, null, 0, null],
    ["plain", false, "0", 0, null],
    ["plain", false, 0, 1, null],
    ["plain", false, 0, null, "SIGTERM"],
    ["plain", true, 2, 2, null],
    ["automovie", true, 0, 0, null],
    ["automovie", false, 2, 2, null],
    ["automovie", true, -1, -1, null],
    ["automovie", true, 256, 256, null],
    ["automovie", true, 1.5, 1.5, null],
  ] as const) {
    const { session, ack, end } = launch(kind, failed);
    const pending = session.close();
    ack(status);
    end(code, signal);
    await assert.rejects(pending, /invalid watch stop/);
  }

  {
    const { session, ack, end } = launch();
    const pending = session.close();
    ack(0);
    ack(0);
    end(0);
    await assert.rejects(pending, /duplicate watch stop receipt/);
  }

  {
    const { session, ack, end } = launch();
    ack(0);
    const pending = session.close();
    ack(0, "other");
    end(0);
    ack(0);
    await assert.rejects(pending, /missing watch stop receipt/);
  }

  {
    const { session, child, ack, end } = launch();
    child.send = (_message, done) => {
      setImmediate(() => done?.(new Error("late send failure")));
      return true;
    };
    const pending = session.close();
    ack(0);
    end(0);
    await assert.rejects(pending, /late send failure/);
  }

  {
    const { session, child, ack, end } = launch();
    const pending = session.close();
    child.emit("error", new Error("launcher error"));
    ack(0);
    end(0);
    await assert.rejects(pending, /launcher error/);
  }

  for (const request of ["settle", "stop", "cleanup"]) {
    const { session, child, kills } = launch();
    child.send = (_message, done) => {
      if (request === "cleanup") throw new Error("lost connection");
      queueMicrotask(() => done?.(new Error("IPC failed")));
      return true;
    };
    if (request === "settle") {
      const rejected = assert.rejects(session.settle(0), /IPC failed/);
      await expireTimer(2);
      await rejected;
    }
    if (request === "stop") await assert.rejects(session.close(), /IPC failed/);
    else await session.close(false);
    assert.deepEqual(kills, ["SIGKILL"]);
  }

  for (const refused of [false, true]) {
    const { session, child, kills, ack } = launch();
    if (refused) child.kill = () => false;
    const rejected = assert.rejects(
      session.close(),
      refused ? /could not kill watch/ : /watch stop timed out/,
    );
    ack(0);
    await expireTimer(20_000);
    await turn();
    assert.deepEqual(kills, refused ? [] : ["SIGKILL"]);
    await rejected;
    assert.equal(child.stdout.destroyed, refused);
    assert.equal(child.stderr.destroyed, refused);
  }

  {
    const { session, child, kills, ack } = launch();
    const rejected = assert.rejects(session.close(), /watch stop timed out/);
    ack(0);
    child.emit("exit", 0, null);
    await expireTimer(20_000);
    await rejected;
    assert.deepEqual(kills, []);
    assert.ok(child.stdout.destroyed && child.stderr.destroyed);
  }
}

/** Supply one completed report and leave each subsequent event to the case. */
function launch(kind: "plain" | "automovie" = "plain", failed = false) {
  const requests: unknown[] = [];
  const kills: string[] = [];
  const child = Object.assign(new EventEmitter(), {
    pid: 1,
    unref: () => {},
    connected: true,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null,
    signalCode: null,
    send(message: unknown, done?: (error: Error | null) => void): boolean {
      requests.push(message);
      done?.(null);
      return false;
    },
    kill(signal: NodeJS.Signals): boolean {
      kills.push(signal);
      end(null, signal);
      return true;
    },
  });
  const end = (code: number | null, signal: NodeJS.Signals | null = null) => {
    child.emit("exit", code, signal);
    child.emit("close", code, signal);
  };
  const ack = (status: unknown, id = "stop") =>
    child.emit("message", { type: "ttsc.watch.stopped", id, status });
  const session = new Watch(
    { project: () => ".", file: () => "ttsc", environment: () => ({}) },
    "candidate",
    kind,
    () => child as unknown as ChildProcess,
    (launcher) => launcher.kill("SIGKILL"),
  );
  child.stdout.write(`[ttsc] watch build ${failed ? "failed" : "complete"}\n`);
  return { session, child, requests, kills, end, ack };
}
