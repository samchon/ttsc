import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { Worker } from "node:worker_threads";

import { serializeCompilerError } from "../../../../../packages/ttsc/src/internal/serializeCompilerError";
import { AsyncWatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/AsyncWatchTopology";
import type { WatchTopologyWorkerProtocol } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopologyWorkerProtocol";

/**
 * Verifies errors a watch topology worker reports arrive as Errors.
 *
 * The worker serializes every thrown value before posting it. The launcher
 * prints a watch error by its message, so a payload forwarded as plain data
 * printed `[object Object]` and hid the failure.
 *
 * 1. Post a serialized error event and require `onError` to receive an Error with
 *    the original message and cause.
 * 2. Reject a request with a serialized error and require the caller's rejection
 *    to be an Error with the original message.
 *
 * @evidence contracts/testing.md#behavioral-verification Drives the real AsyncWatchTopology through its worker factory with an in-memory worker that posts payloads produced by the real serializeCompilerError.
 * @evidence contracts/testing.md#independent-expectations The messages and cause are authored literals; the assertions compare them with what the callbacks and rejection receive.
 * @evidence contracts/testing.md#distinguishing-cases An error event and a rejected request take different receiving paths, and both must restore the payload.
 * @evidence contracts/testing.md#execution-ownership Unit test discovered once under src/features/watch; the worker is an in-memory EventEmitter, so no thread, compiler or OS watcher starts.
 */
export async function test_watch_topology_worker_restores_reported_errors(): Promise<void> {
  const worker = new FakeWorker();
  const errors: Array<{ error: unknown; location: string }> = [];
  const topology = new AsyncWatchTopology(
    { cwd: process.cwd(), files: [], tsconfig: "tsconfig.json" },
    {
      onError: (location, error) => errors.push({ error, location }),
      onFailure: (error) => {
        throw new Error("unexpected terminal failure", { cause: error });
      },
      onInputChange: () => {},
      onTopologyChange: () => {},
    },
    () => worker as unknown as Worker,
  );

  worker.emit("message", {
    event: "error",
    location: "pkg/tsconfig.json",
    error: serializeCompilerError(
      new Error("listing failed", { cause: new Error("tsgo missing") }),
    ),
  } satisfies WatchTopologyWorkerProtocol.Reply);
  assert.equal(errors.length, 1);
  const reported = errors[0]!.error;
  assert.ok(reported instanceof Error, "a reported error must be an Error");
  assert.equal(reported.message, "listing failed");
  assert.ok(reported.cause instanceof Error);
  assert.equal((reported.cause as Error).message, "tsgo missing");

  const refreshed = topology.refresh(false);
  const request = worker.posted.at(-1)!;
  worker.emit("message", {
    id: request.id,
    ok: false,
    error: serializeCompilerError(new Error("refresh failed")),
  } satisfies WatchTopologyWorkerProtocol.Reply);
  await assert.rejects(refreshed, (error: unknown) => {
    assert.ok(error instanceof Error, "a rejection must be an Error");
    assert.equal(error.message, "refresh failed");
    return true;
  });

  const closed = topology.close();
  const close = worker.posted.at(-1)!;
  worker.emit("message", {
    id: close.id,
    ok: true,
  } satisfies WatchTopologyWorkerProtocol.Reply);
  worker.emit("exit", 0);
  await closed;
}

/** An in-memory worker that records requests and replays authored replies. */
class FakeWorker extends EventEmitter {
  public readonly posted: Array<{ id: number }> = [];

  public postMessage(message: { id: number }): void {
    this.posted.push(message);
  }

  public async terminate(): Promise<number> {
    this.emit("exit", 1);
    return 1;
  }
}
