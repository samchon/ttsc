import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

import { createUnitRefusals } from "../../../../utils/src/internal/createUnitRefusals";
import { guardUnitGlobals } from "../../../../utils/src/internal/guardUnitGlobals";

/**
 * Verifies no unit case can replace a timer, the clock, the runtime's identity
 * or a standard stream, not even for a moment.
 *
 * The cases of a worker share its globals. A replaced one reaches modules and
 * callbacks of other code, and five cases had done it before the guard saw it
 * (samchon/ttsc#2350).
 *
 * 1. Guard an object with an own and an inherited member, assign, redefine and
 *    delete them, and require the first value and a recorded refusal.
 * 2. Assign every guarded global in a thread, which installs the guard itself.
 *
 * @evidence contracts/testing.md#behavioral-verification The guard wraps an object the case supplies. The installed guard is asked in a thread that opens a record of its own, so the runner does not count these deeds.
 * @evidence contracts/testing.md#independent-expectations The names are listed by hand, and Node documents that a member that is not configurable refuses its redefinition.
 * @evidence contracts/testing.md#distinguishing-cases An own and an inherited member, an assignment and a redefinition, and a guarded against a free member differ.
 * @evidence contracts/testing.md#execution-ownership An in-process unit. Its thread starts nothing and ends in the case.
 */
export async function test_unit_guard_lets_no_case_replace_a_global(): Promise<void> {
  // 1.
  const write = (): string => "written";
  const owner = Object.assign(Object.create({ write }) as { write: unknown }, {
    execPath: "/node",
    title: "free",
  });
  const { enter, refuse } = createUnitRefusals((deed) =>
    assert.fail(`${deed} belongs to no case`),
  );
  guardUnitGlobals([["process", owner, ["execPath", "write"]]], refuse);
  const refusals = enter("test_globals");
  assert.throws(() => (owner.execPath = "/other"), {
    message: "A unit case must not replace process.execPath: test_globals",
  });
  assert.throws(() => (owner.write = write), /must not replace process\.write/);
  assert.throws(
    () => Object.defineProperty(owner, "execPath", { value: "/other" }),
    TypeError,
  );
  assert.throws(() => delete (owner as { write?: unknown }).write, TypeError);
  owner.title = "changed";
  assert.deepEqual([owner.execPath, owner.write], ["/node", write]);
  assert.deepEqual(Object.keys(owner), ["execPath", "title"]);
  assert.deepEqual(refusals(), [
    "replace process.execPath",
    "replace process.write",
  ]);

  // 2.
  const names = [
    "globalThis.setTimeout",
    "globalThis.clearTimeout",
    "globalThis.setInterval",
    "globalThis.clearInterval",
    "globalThis.setImmediate",
    "globalThis.clearImmediate",
    "AbortSignal.timeout",
    "Atomics.wait",
    ...(typeof Atomics.waitAsync === "function" ? ["Atomics.waitAsync"] : []),
    "Date.now",
    "process.arch",
    "process.execPath",
    "process.platform",
    "process.stdout.write",
    "process.stderr.write",
  ];
  const thread = new Worker(
    `const errors = [];
    require(require("node:worker_threads").workerData).enterCase("test_thread");
    ${names
      .map(
        (name) =>
          `try { ${name} = undefined; } catch ({ message }) { errors.push(message); }`,
      )
      .join("\n")}
    require("node:worker_threads").parentPort.postMessage(errors);`,
    {
      eval: true,
      workerData: fileURLToPath(
        new URL(
          "../../../../utils/src/internal/installUnitProcessGuard.cjs",
          import.meta.url,
        ),
      ),
    },
  );
  const errors = await new Promise<string[]>((resolve, reject) => {
    thread.once("message", resolve);
    thread.once("error", reject);
  });
  await thread.terminate();
  assert.deepEqual(
    errors.map(
      (error) => /must not (replace [\w.]+): test_thread$/.exec(error)?.[1],
    ),
    names.map((name) => `replace ${name}`),
  );
}
