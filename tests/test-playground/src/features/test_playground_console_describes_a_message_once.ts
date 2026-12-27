import assert from "node:assert/strict";

import { describeConsoleMessage } from "../../../../packages/playground/src/react/internal/describeConsoleMessage";
import type { IConsoleMessage } from "../../../../packages/playground/src/structures/IConsoleMessage";

/**
 * Verifies the console describes each printed message once, whatever number of
 * times it renders.
 *
 * Every batch renders all messages. Each was described again, so n lines cost
 * n²/2 descriptions and ran the getters of the program each time
 * (samchon/ttsc#3623).
 *
 * 1. Render a growing list as the viewer does, with a getter in every message.
 * 2. Require one getter call for each message.
 * 3. Print the same object again and require a new description.
 *
 * @evidence contracts/testing.md#behavioral-verification Getter calls count the descriptions, and the returned text is compared with the printed values.
 * @evidence contracts/testing.md#independent-expectations One description for each message is the least work that shows it; the authored values give the text.
 * @evidence contracts/testing.md#distinguishing-cases Fifty renders of the same messages contrast with a second message that holds the same object, whose value has changed.
 * @evidence contracts/testing.md#execution-ownership This unit calls the function that the viewer calls; React does not run.
 */
export const test_playground_console_describes_a_message_once = () => {
  let reads = 0;
  const print = (): IConsoleMessage => ({
    type: "log",
    value: [
      "n",
      {
        get count() {
          return ++reads;
        },
      },
    ],
  });
  const shown: IConsoleMessage[] = [];
  for (let render = 0; render < 50; ++render) {
    shown.push(print());
    for (const message of shown) describeConsoleMessage(message);
  }
  assert.equal(reads, 50, "getter calls");

  const text = (message: IConsoleMessage): string[] =>
    describeConsoleMessage(message).map((segments) =>
      segments.map((segment) => segment.text).join(""),
    );
  assert.deepEqual(text(shown[0]!), ['"n"', "{ count: 1 }"]);
  assert.deepEqual(text({ type: "warn", value: shown[0]!.value }), [
    '"n"',
    "{ count: 51 }",
  ]);
};
