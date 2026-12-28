import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { traceInvocation } from "../../../../../packages/unplugin/src/core/tracing/traceInvocation";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies an event over its byte budget leaves a mark instead of its text, and
 * a writer without budget leaves nothing.
 *
 * The tests of the packed product count compiles from these events. An event
 * that was dropped without a mark would read as work that never ran.
 *
 * 1. Write one event within the budget.
 * 2. Write one larger than an event may be.
 * 3. Write one after the budget of the process is spent.
 * 4. Ask for a writer without a root, and with a relative one.
 *
 * @evidence contracts/testing.md#behavioral-verification The real writer appends to a file, which is read back line by line.
 * @evidence contracts/testing.md#independent-expectations The names, the fields and the text whose size exceeds the limit are authored here.
 * @evidence contracts/testing.md#distinguishing-cases An event within both limits, one over the first and one over the second. Only an absolute root opens a writer.
 * @evidence contracts/testing.md#execution-ownership One in-process unit on a temporary directory. The environment and the limits are parameters.
 */
export function test_trace_events_keep_their_byte_budget(): void {
  const open = (event: number, writer: number) => {
    const root = TestProject.tmpdir("ttsc-trace-budget-");
    const write = traceInvocation({ TTSC_E2E_TRACE: root }, { event, writer });
    assert.ok(write);
    return {
      events: () =>
        fs.readdirSync(root).flatMap((name) =>
          fs
            .readFileSync(path.join(root, name), "utf8")
            .trimEnd()
            .split("\n")
            .map((line): Record<string, unknown> => JSON.parse(line)),
        ),
      write,
    };
  };
  const text = "x".repeat(4_096);

  const { events, write } = open(4_096, Number.MAX_SAFE_INTEGER);
  write("small", { data: { count: 1 } });
  write("large", { data: { text } });
  write("later");
  const [small, large, later, ...others] = events();
  assert.equal(others.length, 0);
  assert.equal(small!.event, "small");
  assert.deepEqual(small!.data, {
    count: 1,
    writerRuntime: process.version,
  });
  assert.equal(large!.event, "integrity-failure");
  const { observedBytes, ...failure } = large!.data as {
    observedBytes: number;
  };
  assert.ok(observedBytes > text.length);
  assert.deepEqual(failure, {
    reason: "trace-byte-budget",
    writerRuntime: process.version,
  });
  assert.equal(later!.event, "later");
  assert.deepEqual(
    [large!.sequence, later!.sequence],
    [Number(small!.sequence) + 1, Number(small!.sequence) + 2],
    "the mark keeps the place of its event",
  );

  const spent = open(4_096, 0);
  spent.write("small");
  assert.deepEqual(spent.events(), [], "not even the mark fits");

  assert.equal(traceInvocation({}), undefined);
  assert.equal(traceInvocation({ TTSC_E2E_TRACE: "relative" }), undefined);
}
