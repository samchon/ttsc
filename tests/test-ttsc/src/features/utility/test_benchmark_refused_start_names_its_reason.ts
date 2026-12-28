import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";

import { EvidenceBenchmarkSpawn } from "../../../../../benchmarks/evidence/src/EvidenceBenchmarkSpawn.ts";

/**
 * Verifies a refused process start reaches the runner as an error (#3701).
 *
 * 1. Return a child without a process ID, and report the refusal afterwards.
 * 2. Refuse with an exception.
 * 3. Return a child that the system accepted.
 *
 * @evidence contracts/testing.md#behavioral-verification The runner starts the app-server and each judge through this function and records its error.
 * @evidence contracts/testing.md#independent-expectations Node.js leaves the process ID undefined and emits `error` later. An `error` event without a listener throws.
 * @evidence contracts/testing.md#distinguishing-cases The reason arrives after the child is returned, so a check of the process ID alone would lose it. The accepted child gets no listener.
 * @evidence contracts/testing.md#execution-ownership An event emitter stands for the child, and no process starts.
 */
export async function test_benchmark_refused_start_names_its_reason(): Promise<void> {
  type Child = EventEmitter & Pick<ChildProcess, "once" | "pid">;
  const child = (pid?: number): Child =>
    Object.assign(new EventEmitter(), { pid }) as Child;

  const refusal = new Error("spawn codex ENOENT");
  await assert.rejects(
    EvidenceBenchmarkSpawn.start(() => {
      const refused = child();
      process.nextTick(() => refused.emit("error", refusal));
      return refused;
    }),
    (error) => error === refusal,
  );

  const exception = new Error("spawn EINVAL");
  await assert.rejects(
    EvidenceBenchmarkSpawn.start((): Child => {
      throw exception;
    }),
    (error) => error === exception,
  );

  const accepted = child(7);
  assert.equal(await EvidenceBenchmarkSpawn.start(() => accepted), accepted);
  assert.equal(accepted.listenerCount("error"), 0);
}
