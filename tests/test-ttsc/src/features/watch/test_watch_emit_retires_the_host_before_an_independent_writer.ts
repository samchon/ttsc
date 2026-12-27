import assert from "node:assert/strict";
import fs from "node:fs";

import { authorWatchCompiler } from "../../internal/authorWatchCompiler";

/**
 * Verifies an independent full emit retires the previous writer's state
 * (#3533).
 *
 * 1. Request a full listing between resident emits. Require the old host to have
 *    exited before the command and a new one to take the next edit.
 * 2. Repeat between fallback emits. The next command must start without the
 *    private file that describes the previous writer's outputs.
 *
 * @evidence contracts/testing.md#behavioral-verification The session routes a forwarded listEmittedFiles flag through the actual dispatch and incremental gates. A supplied command records live hosts and reads the private file.
 * @evidence contracts/testing.md#independent-expectations A full listing needs a full emit. No retained compiler can rely on the outputs it wrote before that emit.
 * @evidence contracts/testing.md#distinguishing-cases A running host and a fallback file carry state separately. Consecutive fallback reuse belongs to the build-info unit.
 * @evidence contracts/testing.md#execution-ownership This exported unit runs over a temporary installation with in-process host and command answers.
 */
export async function test_watch_emit_retires_the_host_before_an_independent_writer(): Promise<void> {
  const watch = authorWatchCompiler();
  const { answer, concurrent, launches, states } = watch;
  const list = () =>
    watch.run({ complete: true }, { passthrough: ["--listEmittedFiles"] });
  try {
    answer.host = { programFiles: [watch.a] };
    answer.status = 0;
    await watch.run();
    await list();
    assert.deepEqual(
      concurrent,
      [0],
      "a full listing wrote beside the resident compiler",
    );
    assert.equal(states.length, 0);
    await watch.run();
    assert.deepEqual(launches, ["host 1", "emit 2", "host 3"]);

    answer.host = { declined: true };
    await watch.run();
    const { file } = states[0]!;
    assert.ok(fs.existsSync(file));
    await list();
    assert.equal(fs.existsSync(file), false);
    await watch.run();
    assert.deepEqual(states, [
      { file, reused: false },
      { file, reused: false },
    ]);
    assert.deepEqual(concurrent, [0, 0, 0, 0]);
  } finally {
    await watch.close();
  }
}
