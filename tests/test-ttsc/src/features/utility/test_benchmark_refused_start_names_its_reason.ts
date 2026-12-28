import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";

import { EvidenceBenchmarkSpawn } from "../../../../../benchmarks/evidence/src/EvidenceBenchmarkSpawn.ts";

/**
 * Verifies a refused process start reaches the runner as an error (#3701).
 *
 * 1. Return a child without a process ID, and report the refusal afterwards.
 * 2. Refuse with an exception of the system, and with one of a wrong call.
 * 3. Return a child that the system accepted.
 *
 * @evidence contracts/testing.md#behavioral-verification The runner starts the app-server and each judge through this function and records its error.
 * @evidence contracts/testing.md#independent-expectations Node.js leaves the process ID undefined and emits `error` later, or throws the error of the system. An `error` event without a listener throws.
 * @evidence contracts/testing.md#distinguishing-cases The reason arrives after the child is returned, so a check of the process ID alone would lose it. The accepted child is handed on as it is.
 * @evidence contracts/testing.md#execution-ownership An event emitter stands for the child, and no process starts.
 */
export async function test_benchmark_refused_start_names_its_reason(): Promise<void> {
  const child = (pid?: number) =>
    Object.assign(new EventEmitter(), { pid }) as unknown as ChildProcess;

  const refusal = new Error("spawn codex ENOENT");
  await assert.rejects(
    EvidenceBenchmarkSpawn.start(() => {
      const refused = child();
      process.nextTick(() => refused.emit("error", refusal));
      return refused;
    }),
    (error) => error === refusal,
  );

  for (const exception of [
    Object.assign(new Error("spawn EMFILE"), {
      errno: -24,
      syscall: "spawn codex",
    }),
    new TypeError("The options are wrong."),
  ])
    await assert.rejects(
      EvidenceBenchmarkSpawn.start(() => {
        throw exception;
      }),
      (error) => error === exception,
    );

  const accepted = child(7);
  const started = await EvidenceBenchmarkSpawn.start(() => accepted);
  assert.equal(started.process, accepted);
  assert.equal(started.pid, 7);
}
