import assert from "node:assert/strict";

import { PlaygroundConsole } from "../../../../packages/playground/src/react/internal/PlaygroundConsole";
import { PlaygroundExecutionLifecycle } from "../../../../packages/playground/src/react/internal/PlaygroundExecutionLifecycle";
import type { IConsoleMessage } from "../../../../packages/playground/src/structures/IConsoleMessage";

/**
 * Verifies the Execute console publishes every message of a current attempt
 * once, and none of a superseded one.
 *
 * Each call published a copy of all messages, so n lines copied n²/2 references
 * (samchon/ttsc#2826). Output after the program body returned was dropped
 * (samchon/ttsc#2825).
 *
 * 1. Print in a loop and from promises that follow it: one batch arrives, later
 *    than the calls.
 * 2. Print from a timer that runs after the body returned: a second batch holds
 *    that message alone.
 * 3. Supersede the attempt while a message waits, and print again: neither
 *    arrives.
 *
 * @evidence contracts/testing.md#behavioral-verification The real console and lifecycle run over real timers, and the batches that the shell would append are recorded.
 * @evidence contracts/testing.md#independent-expectations The authored calls give each batch; one batch for each timer turn is the work a loop may cause.
 * @evidence contracts/testing.md#distinguishing-cases A synchronous call, a promise callback, a late timer, a waiting message and a call after supersession are separate.
 * @evidence contracts/testing.md#execution-ownership In-process unit without React or a browser; every timer it starts ends in the case.
 */
export const test_playground_console_publishes_each_message_once =
  async (): Promise<void> => {
    const turn = (): Promise<void> =>
      new Promise((resolve) => setTimeout(resolve, 0));
    const lifecycle = new PlaygroundExecutionLifecycle();
    const batches: IConsoleMessage[][] = [];
    const output = new PlaygroundConsole(lifecycle.begin(), (messages) =>
      batches.push(messages),
    );

    output.push("log", ["a", 1]);
    output.push("warn", ["b"]);
    for (const value of ["c", "d"]) {
      await Promise.resolve();
      output.push("log", [value]);
    }
    assert.deepEqual(batches, [], "a batch waits for the calls that follow");
    await turn();
    const first: IConsoleMessage[] = [
      { type: "log", value: ["a", 1] },
      { type: "warn", value: ["b"] },
      { type: "log", value: ["c"] },
      { type: "log", value: ["d"] },
    ];
    assert.deepEqual(batches, [first]);

    setTimeout(() => output.push("error", ["late"]), 0);
    await turn();
    await turn();
    const both = [first, [{ type: "error", value: ["late"] }]];
    assert.deepEqual(batches, both);

    output.push("log", ["waiting"]);
    lifecycle.invalidate("source changed");
    output.push("log", ["superseded"]);
    await turn();
    lifecycle.begin();
    output.push("log", ["superseded"]);
    await turn();
    assert.deepEqual(batches, both);
  };
