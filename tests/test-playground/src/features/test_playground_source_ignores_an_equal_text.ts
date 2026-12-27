import assert from "node:assert/strict";

import { PlaygroundSource } from "../../../../packages/playground/src/react/internal/PlaygroundSource";

/**
 * Verifies an update with the shown text is no change.
 *
 * Reset during a compile cancelled it, and React ran no effect for the equal
 * text, so the result pane stayed blank (samchon/ttsc#3623).
 *
 * 1. Give the first text again and require neither the work of a change nor a new
 *    version.
 * 2. Give another text and require both, with the new text already in place when
 *    the work runs.
 * 3. Return to the first text and require a third version.
 *
 * @evidence contracts/testing.md#behavioral-verification The runs of the work, the text and the version are read after each update; the shell passes what cancels a compile as that work.
 * @evidence contracts/testing.md#independent-expectations React documents that setting an equal state runs no effect, so an equal text must not cancel.
 * @evidence contracts/testing.md#distinguishing-cases The first text is given while it is shown and again after another one was.
 * @evidence contracts/testing.md#execution-ownership This unit drives the state object of the shell in process; React does not run.
 */
export const test_playground_source_ignores_an_equal_text = () => {
  const source = new PlaygroundSource("a");
  const seen: [text: string, version: number][] = [];
  const update = (next: string): void =>
    source.update(next, () => seen.push([source.text, source.version]));

  const first = source.version;
  update("a");
  assert.deepEqual(seen, [], "an equal text ran the work of a change");
  assert.equal(source.version, first);

  update("b");
  const second = source.version;
  assert.notEqual(second, first);
  assert.deepEqual(seen, [["b", second]]);
  update("b");
  assert.equal(seen.length, 1);

  update("a");
  const third = source.version;
  assert.deepEqual(seen, [
    ["b", second],
    ["a", third],
  ]);
  assert.equal(new Set([first, second, third]).size, 3);
};
