import type { IConsoleMessage } from "../../structures/IConsoleMessage";
import {
  type IConsoleSegment,
  describeConsoleValue,
} from "./describeConsoleValue";

const described = new WeakMap<IConsoleMessage, IConsoleSegment[][]>();

/**
 * Describe the arguments of one printed message, once.
 *
 * WARNING (samchon/ttsc#3623): the console renders all messages for each batch.
 * Describing them again would run the getters of the user's objects every time
 * and describe n²/2 messages for n lines.
 *
 * @evidence contracts/common.md#principled-implementation A message never changes after it was printed, so its identity decides whether the first answer still holds, and the weak key releases the answer with the message.
 * @evidence contracts/common.md#clear-and-simple-design This function owns the reuse; describeConsoleValue stays pure and the viewer only renders.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Every message of any kind takes this path, and no message is left out to save work.
 * @evidence contracts/common.md#meaningful-documentation Native prose names the repeated work that the reuse prevents.
 */
export function describeConsoleMessage(
  message: IConsoleMessage,
): IConsoleSegment[][] {
  let segments = described.get(message);
  if (segments === undefined) {
    const values = Array.isArray(message.value)
      ? message.value
      : [message.value];
    segments = values.map(describeConsoleValue);
    described.set(message, segments);
  }
  return segments;
}
