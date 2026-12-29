import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { SharedE2ETrace } from "ttsc/internal/e2e-trace";

import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies an event over its byte budget leaves an integrity mark instead of
 * its text, and a writer without budget writes a sidecar integrity marker.
 *
 * The tests of the packed product count compiles from these events. An event
 * that was dropped without a mark would read as work that never ran.
 *
 * 1. Write one event within the budget.
 * 2. Write one larger than an event may be.
 * 3. Write one after the budget of the process is spent.
 * 4. Ask for a writer without a root, and with a relative one.
 *
 * @evidence contracts/testing.md#behavioral-verification The shared E2E trace writer appends to a file, which is read back line by line.
 * @evidence contracts/testing.md#independent-expectations The names, the fields and the text whose size exceeds the limit are authored here.
 * @evidence contracts/testing.md#distinguishing-cases An event within both limits, one over the first and one over the second. Only an absolute root opens a writer.
 * @evidence contracts/testing.md#execution-ownership One in-process unit on a temporary directory. The root and the limits are parameters.
 */
export function test_trace_events_keep_their_byte_budget(): void {
  const open = (event: number, writer: number) => {
    const root = TestProject.tmpdir("ttsc-trace-budget-");
    const write = SharedE2ETrace.open(root, { limits: { event, writer } });
    assert.ok(write);
    return {
      events: () =>
        fs
          .readdirSync(root)
          .filter((name) => name.endsWith(".jsonl"))
          .flatMap((name) =>
            fs
              .readFileSync(path.join(root, name), "utf8")
              .trimEnd()
              .split("\n")
              .map((line): Record<string, unknown> => JSON.parse(line)),
          ),
      files: () => fs.readdirSync(root),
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
  assert.equal(large!.event, "trace-integrity-failure");
  assert.deepEqual(large!.data, {
    operation: "event-append",
    failedEvent: "large",
    error: "writer output budget exceeded",
    writerRuntime: process.version,
  });
  assert.equal(later!.event, "later");
  assert.deepEqual(
    [large!.sequence, later!.sequence],
    [Number(small!.sequence) + 2, Number(small!.sequence) + 3],
    "the dropped event's sequence gap and the following integrity mark stay ordered",
  );

  const spent = open(4_096, 0);
  spent.write("small");
  assert.deepEqual(spent.events(), [], "not even the mark fits in jsonl");
  assert.ok(
    spent.files().some((name) => name.endsWith(".integrity")),
    "budget exhaustion writes sidecar integrity marker",
  );

  assert.equal(SharedE2ETrace.open(undefined), undefined);
  assert.equal(SharedE2ETrace.open("relative"), undefined);
}
