import assert from "node:assert/strict";

import { PlaygroundSource } from "../../../../packages/playground/src/react/internal/PlaygroundSource";

/**
 * Verifies an update with the shown text is no change.
 *
 * Reset during a compile cancelled it, and React ran no effect for the equal
 * text, so the result pane stayed blank (samchon/ttsc#3623).
 *
 * 1. Give the first text again and require neither a change nor a new version.
 * 2. Give another text and require both.
 * 3. Return to the first text and require a third version.
 *
 * @evidence contracts/testing.md#behavioral-verification The returned decision, the text and the version are read after each update; the shell cancels work only for a true decision.
 * @evidence contracts/testing.md#independent-expectations React documents that setting an equal state runs no effect, so an equal text must not cancel.
 * @evidence contracts/testing.md#distinguishing-cases The first text is given while it is shown and again after another one was.
 * @evidence contracts/testing.md#execution-ownership This unit drives the state object of the shell in process; React does not run.
 */
export const test_playground_source_ignores_an_equal_text = () => {
  const source = new PlaygroundSource("a");
  const first = source.version;
  assert.equal(source.update("a"), false);
  assert.equal(source.version, first);

  assert.equal(source.update("b"), true);
  assert.equal(source.text, "b");
  const second = source.version;
  assert.notEqual(second, first);
  assert.equal(source.update("b"), false);

  assert.equal(source.update("a"), true);
  assert.equal(source.text, "a");
  assert.equal(new Set([first, second, source.version]).size, 3);
};
