import assert from "node:assert/strict";

import { findClockLoops } from "../../../../../config/findClockLoops";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies the search of the unit runner finds each loop that the clock ends,
 * and no other loop that reads it.
 *
 * A loop that asks the clock until a deadline waits for real time, and no guard
 * over the timers can see it (samchon/ttsc#2350).
 *
 * 1. Search loops that a clock in the head, in the body or behind a function ends,
 *    and require the line of the loop.
 * 2. Search loops that the clock cannot end, and require nothing.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the search that `config/test-units.mjs` runs over every unit source.
 * @evidence contracts/testing.md#independent-expectations Each loop is judged by hand from whether the clock can end it.
 * @evidence contracts/testing.md#distinguishing-cases A clock in the head, the body, a named function or one behind functions declared later differs from one read once, a fixed date and a loop over a collection that nothing leaves, or that something leaves whatever the clock says.
 * @evidence contracts/testing.md#execution-ownership An in-process unit over authored text; no loop of it runs.
 */
export function test_a_loop_that_the_clock_ends_is_found_in_its_source(): void {
  const ledger = new TestFailureLedger();
  for (const [text, waits] of [
    ["while (Date.now() < end) step();", true],
    ["do step(); while (performance.now() < end);", true],
    ["for (;;) if (process.hrtime.bigint() > end) break;", true],
    ["for (let i = 0; new Date() < end; ++i) step();", true],
    ["while (true) { if (process.uptime() > end) break; }", true],
    ["const late = () => Date.now() > end;\nwhile (!late()) step();", true],
    [
      "function late() { return Date.now() > end; }\ndo step(); while (!late());",
      true,
    ],
    [
      "const late = () => now() > end;\nconst now = () => tick();\nconst tick = () => Date.now();\nwhile (!late()) step();",
      true,
    ],
    ["const now = Date.now;\nwhile (now() < end) step();", true],
    ["const { now: tick } = performance;\nwhile (tick() < end) step();", true],
    ["for (const x of xs) { if (Date.now() > end) break; }", true],
    [
      "for (const x of xs) { const now = Date.now(); if (now < end) continue; return; }",
      true,
    ],
    ["for (const x of xs) step(x, Date.now());", false],
    [
      "for (const x of xs) { const start = Date.now(); if (!x) throw x; step(start); }",
      false,
    ],
    [
      "for (const x of xs) switch (x) { case 1: step(Date.now()); break; }",
      false,
    ],
    ["while (queue.length) queue.pop();", false],
    ["while (new Date(0) < end) step();", false],
    ["const start = Date.now();\nwhile (step()) count(start);", false],
  ] as const)
    ledger.row(text, () => {
      const lines = text.split("\n");
      assert.deepEqual(
        findClockLoops("a.ts", text),
        waits ? [`a.ts:${lines.length}: ${lines.at(-1)}`] : [],
      );
    });
  ledger.throwIfFailed("a loop was judged wrongly");
}
