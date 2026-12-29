import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies each proof of a stored build is told the inputs that moved last, the
 * latest first.
 *
 * The file a user edits is most likely the one edited before. Asked first, it
 * ends the proof of a stale build at once instead of after thousands of other
 * inputs.
 *
 * 1. Move one input after another, one of them again.
 * 2. Move more inputs than the store remembers.
 * 3. Damage the remembered order.
 *
 * @evidence contracts/testing.md#behavioral-verification The production store keeps the order in a file of its own, and each proof of a later request receives it.
 * @evidence contracts/testing.md#independent-expectations The scenario names each moved input, so the order follows from it. A request whose input moved builds, and proves its new build a second time.
 * @evidence contracts/testing.md#distinguishing-cases A first and a repeated move, a request without one, the seventeenth input and three kinds of damage differ.
 * @evidence contracts/testing.md#execution-ownership A unit over private folders that starts no process.
 */
export function test_a_lookup_asks_the_latest_moved_inputs_first(): void {
  const root = TestProject.tmpdir("ttsx-moved-order-");
  const store = path.join(root, "store");
  let sequence = 0;
  /** What each proof of a request is told, when the first one finds `moved`. */
  const asks = (moved?: string): string[][] => {
    const emitDir = path.join(root, `run-${++sequence}`);
    const output = path.join(emitDir, "main.js");
    const answers = [moved];
    const asked: string[][] = [];
    fs.mkdirSync(emitDir);
    RuntimeBuildCache.run({
      directory: store,
      emitDir,
      identity: () => "request",
      replay: (_result, _emitDir, first) => {
        asked.push([...(first ?? [])]);
        return answers.shift();
      },
      admit: () => true,
      build: () => {
        fs.writeFileSync(output, "built");
        return {
          status: 0,
          diagnostics: [],
          stdout: "",
          stderr: "",
          emittedSources: { [output]: [path.join(root, "main.ts")] },
          compilerObservations: {},
        };
      },
    });
    return asked;
  };

  // 1.
  assert.deepEqual(asks(), [[]]);
  assert.deepEqual(asks("a"), [[], ["a"]]);
  assert.deepEqual(asks("b"), [["a"], ["b", "a"]]);
  assert.deepEqual(asks("a"), [
    ["b", "a"],
    ["a", "b"],
  ]);
  assert.deepEqual(asks(), [["a", "b"]]);

  // 2.
  const names = Array.from({ length: 16 }, (_, index) => `moved-${index}`);
  for (const name of names) asks(name);
  assert.deepEqual(asks(), [[...names].reverse()], "the latest sixteen stay");

  // 3.
  const order = path.join(
    store,
    fs.readdirSync(store).find((entry) => entry.endsWith(".moved.json"))!,
  );
  const ledger = new TestFailureLedger();
  for (const torn of ["{", '{"0":"a"}', '["a",1]'])
    ledger.row(torn, () => {
      fs.writeFileSync(order, torn);
      assert.deepEqual(asks(), [[]]);
    });
  ledger.throwIfFailed("torn orders of moved inputs");
}
