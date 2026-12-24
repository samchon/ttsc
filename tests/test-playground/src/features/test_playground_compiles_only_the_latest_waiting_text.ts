import assert from "node:assert/strict";

import { PlaygroundCompilerLifecycle } from "../../../../packages/playground/src/react/internal/PlaygroundCompilerLifecycle";

/**
 * Verifies typing during a compile sends the Worker one more text, not one per
 * pause.
 *
 * The Worker serves its requests one after another. Six pauses during one slow
 * compile queued six compiles there, and the answer for the current text came
 * after five that nobody used (samchon/ttsc#2812).
 *
 * 1. Hold the first compile open and request three more texts, each replacing the
 *    one before. Require that nothing else starts, and then only the last.
 * 2. Fail a request, and require that its caller hears it and the next one runs.
 * 3. Replace the Worker during a request, and require that a request of the new
 *    one starts although the old one never answers.
 *
 * @evidence contracts/testing.md#behavioral-verification The production request queue runs, and the started requests and every answer are observed.
 * @evidence contracts/testing.md#independent-expectations One text is current at a time, so of four texts the running and the last one are needed.
 * @evidence contracts/testing.md#distinguishing-cases A replaced text, a rejected request and a Worker that never answers each end their turn in another way.
 * @evidence contracts/testing.md#execution-ownership The case holds promises in this process and starts no Worker.
 */
export const test_playground_compiles_only_the_latest_waiting_text =
  async (): Promise<void> => {
    const lifecycle = new PlaygroundCompilerLifecycle();
    const started: string[] = [];
    let current = "";
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const compile = (
      text: string,
      answer: () => Promise<unknown> = async () => {},
    ): Promise<string | undefined> => {
      current = text;
      return lifecycle.request(
        () => current === text,
        async () => {
          started.push(text);
          await answer();
          return `${text}.js`;
        },
      );
    };

    const answers = [compile("a", () => held)];
    await turn();
    answers.push(compile("b"), compile("c"), compile("d"));
    await turn();
    assert.deepEqual(started, ["a"], "one request at a time");
    release();
    assert.deepEqual(await Promise.all(answers), [
      "a.js",
      undefined,
      undefined,
      "d.js",
    ]);
    assert.deepEqual(started, ["a", "d"]);

    const failed = assert.rejects(
      compile("e", () => Promise.reject(new Error("the Worker failed"))),
      /the Worker failed/,
    );
    await turn();
    assert.equal(await compile("f"), "f.js");
    await failed;

    void compile("g", () => new Promise(() => {}));
    await turn();
    lifecycle.invalidate();
    const next = compile("h");
    await turn();
    assert.equal(started.at(-1), "h", "the new Worker waits for the old one");
    assert.equal(await next, "h.js");
  };

/** Let every promise that can settle do so. */
function turn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}
