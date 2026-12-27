import assert from "node:assert/strict";

import { ConsoleViewer } from "../../../../packages/playground/src/react/ConsoleViewer";
import type { IConsoleMessage } from "../../../../packages/playground/src/structures/IConsoleMessage";

/**
 * Verifies the console describes each printed message once, whatever number of
 * times it renders.
 *
 * Every batch renders all messages. Each was described again, so n lines cost
 * n²/2 descriptions and ran the getters of the program each time
 * (samchon/ttsc#3623).
 *
 * 1. Render a growing list, with a getter in every message.
 * 2. Require one getter call for each message, and the first answer in its row.
 * 3. Print the same object again and require a new description.
 * 4. Render no message and require the text of an empty console.
 *
 * @evidence contracts/testing.md#behavioral-verification Getter calls count the descriptions that rendering the console makes, and the text of each row is compared with the printed values.
 * @evidence contracts/testing.md#independent-expectations One description for each message is the least work that shows it; the authored values give the text.
 * @evidence contracts/testing.md#distinguishing-cases Fifty renders of the same messages contrast with a second message that holds the same object, whose value has changed.
 * @evidence contracts/testing.md#execution-ownership This unit calls the component in process and reads the elements it returns; it holds no hook, so it needs no renderer.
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
  let rows: string[] = [];
  for (let render = 0; render < 50; ++render) {
    shown.push(print());
    rows = rowsOf(shown);
  }
  assert.equal(reads, 50, "getter calls");
  assert.deepEqual(
    rows,
    shown.map((_, i) => `log"n" { count: ${i + 1} }`),
  );

  assert.deepEqual(
    rowsOf([shown[0]!, { type: "warn", value: shown[0]!.value }]),
    ['log"n" { count: 1 }', 'warn"n" { count: 51 }'],
  );
  assert.equal(textOf(ConsoleViewer({ messages: [], empty: "none" })), "none");
};

/** The text of each row that the console shows for the messages. */
const rowsOf = (messages: IConsoleMessage[]): string[] =>
  (ConsoleViewer({ messages }).props.children as unknown[]).map(textOf);

/** The text that React shows for an element without components in it. */
const textOf = (node: unknown): string => {
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(textOf).join("");
  return textOf((node as { props: { children: unknown } }).props.children);
};
