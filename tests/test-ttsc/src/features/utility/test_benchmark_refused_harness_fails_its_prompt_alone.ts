import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";

import { TtscBenchmarkGraphChild } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphChild.ts";

/**
 * Verifies a refused graph harness ends as a failed prompt (#3701).
 *
 * 1. Refuse a start without a later `close`.
 * 2. Print, and close with an exit code or after a signal.
 * 3. Emit an error and then a `close` with a code.
 *
 * @evidence contracts/testing.md#behavioral-verification The suite waits for every harness through this function and prints and stores what it returns.
 * @evidence contracts/testing.md#independent-expectations Node.js emits `error` for a refused start, and a `close` may follow it. An `error` event without a listener throws.
 * @evidence contracts/testing.md#distinguishing-cases The refusal alone has to end the wait. After an error the code of the `close` is ignored, even a zero, while an ordinary end keeps its code.
 * @evidence contracts/testing.md#execution-ownership Event emitters stand for the process and its streams, and no process starts.
 */
export async function test_benchmark_refused_harness_fails_its_prompt_alone(): Promise<void> {
  const harness = () => {
    const stdout = new EventEmitter();
    const stderr = new EventEmitter();
    const child = Object.assign(new EventEmitter(), { stdout, stderr });
    return {
      child,
      stdout,
      stderr,
      ending: TtscBenchmarkGraphChild.end(child as unknown as ChildProcess),
    };
  };

  const refused = harness();
  refused.child.emit("error", new Error("spawn node EAGAIN"));
  assert.deepEqual(await refused.ending, {
    exitCode: null,
    stdout: "",
    stderr: "spawn node EAGAIN",
  });

  for (const exitCode of [0, 3, null]) {
    const closed = harness();
    closed.stdout.emit("data", Buffer.from("one "));
    closed.stdout.emit("data", "two");
    closed.stderr.emit("data", Buffer.from("warning"));
    closed.child.emit("close", exitCode);
    assert.deepEqual(await closed.ending, {
      exitCode,
      stdout: "one two",
      stderr: "warning",
    });
  }

  const both = harness();
  both.stderr.emit("data", "before ");
  both.child.emit("error", new Error("spawn node ENOENT"));
  both.child.emit("close", 0);
  assert.deepEqual(await both.ending, {
    exitCode: null,
    stdout: "",
    stderr: "before spawn node ENOENT",
  });
}
