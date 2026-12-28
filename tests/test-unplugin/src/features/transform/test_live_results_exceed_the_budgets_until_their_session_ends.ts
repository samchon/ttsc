import assert from "node:assert/strict";
import fs from "node:fs";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createCompileWorkers } from "../../internal/shared-compile/createCompileWorkers";
import { createSharedCompileStore } from "../../internal/shared-compile/createSharedCompileStore";

/**
 * Verifies the budgets of a store never cost a live session a result, and hold
 * once that session has ended.
 *
 * A prune that counted live results evicted what the workers of a large
 * workspace still asked for, and each of them compiled again
 * (samchon/ttsc#2143).
 *
 * 1. Publish more projects than the budgets allow, and ask for each again.
 * 2. Publish an older and a newer state of one more project.
 * 3. End the session, publish, and ask for all that is left.
 *
 * @evidence contracts/testing.md#behavioral-verification Real claims publish and adopt in one store, whose files and bytes are measured on the disk.
 * @evidence contracts/testing.md#independent-expectations The budgets are two publications and 4096 bytes, one text is twice as long, and six projects are three times as many.
 * @evidence contracts/testing.md#distinguishing-cases A live against an ended session, and a state in use against an older one that only the budget of history keeps.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary store. An id above every system's limit stands for the ended session.
 */
export async function test_live_results_exceed_the_budgets_until_their_session_ends(): Promise<void> {
  const limits = { bytes: 4096, publications: 2 };
  const store = createSharedCompileStore();
  const { compiles, run } = createCompileWorkers(store, limits);
  const id = (digit: string): string => digit.repeat(32);
  const ledger = new TestFailureLedger();
  await run(id("a"), id("1"), {
    "large.ts": `export const large = "${"x".repeat(8192)}";\n`,
  });
  await ledger.rowAsync("more projects than the budget", async () => {
    for (const round of [0, 1])
      for (const digit of ["b", "c", "d", "e"])
        await run(id(digit), id("1"), {
          "main.ts": `export const ${digit} = ${round};\n`,
        });
    assert.equal(compiles(), 5, "each project is compiled once");
  });
  for (const state of ["1", "2"])
    await run(id("f"), id(state), { "a.ts": `export const a = ${state};\n` });
  ledger.row("an older state beside large live results", () =>
    assert.ok(
      store.published().includes(`${id("f")}-${id("1")}`),
      "live bytes are not charged to the history",
    ),
  );

  for (const marker of store.uses())
    fs.renameSync(
      store.use(marker),
      store.use(marker.replace(/\.[^.]+$/, `.${0x7fffffff}`)),
    );
  const last = `${id("9")}-${id("1")}`;
  await run(id("9"), id("1"), { "z.ts": "export {};\n" });
  ledger.row("the store after the session", () => {
    const kept = store.published().filter((name) => name !== last);
    assert.ok(kept.length <= limits.publications, `${kept.length} kept`);
    const files = [
      ...store.published().map((name) => {
        const [identity, state] = name.split("-") as [string, string];
        return store.manifest(identity, state);
      }),
      ...store.payloads().map(store.payload),
    ];
    const bytes = files.reduce((sum, file) => sum + fs.statSync(file).size, 0);
    assert.ok(bytes <= limits.bytes, `${bytes} bytes kept`);
    assert.deepEqual(
      store.payloads().filter((name) => name.length !== 64),
      [],
      "no half payload",
    );
  });
  await ledger.rowAsync("what is left", async () => {
    const before = compiles();
    for (const name of store.published()) {
      const [identity, state] = name.split("-") as [string, string];
      await run(identity, state, {});
    }
    assert.equal(compiles(), before, "every kept result is adopted");
  });
  ledger.throwIfFailed("the budgets of a store");
}
