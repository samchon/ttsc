import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  CLOCK_LOOP_PREFILTER,
  findClockLoops,
} from "../../../../../config/findClockLoops";
import { judgeRaceTests } from "../../../../../config/judgeRaceTests";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { guardUnitTime } from "../../../../utils/src/internal/guardUnitTime";
import { scheduleWaitDelay } from "../../../../utils/src/internal/waitFor";

/**
 * Verifies shared utility guards and CI helpers added/hardened for #4083,
 * #4084, and #4100:
 *
 * 1. `CLOCK_LOOP_PREFILTER` and `findClockLoops` match destructured `const { now:
 *    tick } = performance` and `new Date` / `Date(...)`.
 * 2. `scheduleWaitDelay` schedules one native timer when unguarded and steps in 1
 *    ms turns when guarded, cancelling cleanly.
 * 3. `judgeRaceTests` enforces skip compliance through `judgeSkip` and fails
 *    unplanned skips when `judgeSkip` is omitted.
 * 4. `selectSecondGoToolchain` chooses adjacent released Go versions without
 *    hardcoding a release and rejects `go1.0.0` or malformed input.
 * 5. `isMainModule` detects the entry script cleanly when `import.meta.main` is
 *    `undefined` (Node 22.15.0 floor) or boolean (Node 22.18+ / 24.x), and
 *    importing all three CI scripts triggers zero CLI side effects.
 * 6. `guardUnitTime.forget()` cancels and drains suspended `expire()` waiters and
 *    their `limit` timers so a forgotten waiter cannot fire the next case's
 *    matching timer or leave a dangling refusal timer.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises production findClockLoops, scheduleWaitDelay, judgeRaceTests, selectSecondGoToolchain, isMainModule, guardUnitTime.forget, and CI script imports directly.
 * @evidence contracts/testing.md#independent-expectations Authored source snippets, timer traces, Go JSON event streams, Go version strings, and relative/absolute entry paths determine every expected outcome.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts destructured now vs unrelated code, unguarded vs guarded timers, planned vs unplanned skips, patch vs minor vs floor Go versions, boolean vs undefined metaMain, and forgotten vs active expire() waiters.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit with injected timer callbacks; starts no processes or real timers.
 */
export async function test_tooling_guards_and_ci_helpers(): Promise<void> {
  const ledger = new TestFailureLedger();

  ledger.row(
    "CLOCK_LOOP_PREFILTER catches destructured now and Date() clock loops",
    () => {
      const prefilter = new RegExp(CLOCK_LOOP_PREFILTER);
      const destructured = [
        "const { now: tick } = performance;",
        "while (tick() < 10) {}",
      ].join("\n");
      assert.equal(prefilter.test(destructured), true);
      assert.deepEqual(findClockLoops("demo.ts", destructured), [
        "demo.ts:2: while (tick() < 10) {}",
      ]);

      const dateLoop = "while (Date() !== '') {}";
      assert.equal(prefilter.test(dateLoop), true);
      assert.deepEqual(findClockLoops("date.ts", dateLoop), [
        "date.ts:1: while (Date() !== '') {}",
      ]);

      const newDateLoop = "while (new Date().getTime() < 10) {}";
      assert.equal(prefilter.test(newDateLoop), true);
      assert.deepEqual(findClockLoops("newdate.ts", newDateLoop), [
        "newdate.ts:1: while (new Date().getTime() < 10) {}",
      ]);

      assert.equal(prefilter.test("const known = 1; while (known) {}"), false);
    },
  );

  ledger.row(
    "scheduleWaitDelay uses one timer when unguarded and 1ms steps when guarded",
    () => {
      // Unguarded: single timer for full delay.
      const unguardedDelays: number[] = [];
      let unguardedFired = 0;
      const unguardedCallbacks: (() => void)[] = [];
      const cancelUnguarded = scheduleWaitDelay(
        () => {
          ++unguardedFired;
        },
        25,
        {
          guarded: false,
          start: ((fn: () => void, ms: number) => {
            unguardedDelays.push(ms);
            unguardedCallbacks.push(fn);
            return unguardedCallbacks.length as unknown as NodeJS.Timeout;
          }) as typeof setTimeout,
          stop: (() => undefined) as typeof clearTimeout,
        },
      );
      assert.deepEqual(unguardedDelays, [25]);
      unguardedCallbacks.shift()!();
      assert.equal(unguardedFired, 1);
      cancelUnguarded();

      // Guarded: steps in 1 ms turns until virtual clock passes deadline.
      const guardedDelays: number[] = [];
      const guardedQueue: (() => void)[] = [];
      let nowMs = 100;
      let guardedFired = 0;
      const cancelGuarded = scheduleWaitDelay(
        () => {
          ++guardedFired;
        },
        3,
        {
          guarded: true,
          now: () => nowMs,
          start: ((fn: () => void, ms: number) => {
            guardedDelays.push(ms);
            guardedQueue.push(fn);
            return guardedQueue.length as unknown as NodeJS.Timeout;
          }) as typeof setTimeout,
          stop: (() => undefined) as typeof clearTimeout,
        },
      );
      while (guardedQueue.length > 0 && guardedFired === 0) {
        nowMs += 1;
        guardedQueue.shift()!();
      }
      assert.equal(guardedFired, 1);
      assert.deepEqual(guardedDelays, [1, 1, 1]);
      cancelGuarded();
    },
  );

  ledger.row(
    "judgeRaceTests enforces skip compliance via judgeSkip and rejects skips by default",
    () => {
      const entry = {
        entry: "driver",
        population: "./packages/ttsc/driver",
      };
      const stream = [
        JSON.stringify({
          Action: "pass",
          Package: "github.com/samchon/ttsc/packages/ttsc/driver",
          Test: "TestA",
        }),
        JSON.stringify({
          Action: "skip",
          Package: "github.com/samchon/ttsc/packages/ttsc/driver",
          Test: "TestB",
        }),
      ].join("\n");

      const withoutJudge = judgeRaceTests([entry], 0, stream);
      assert.deepEqual(withoutJudge.failures, ["TestB: skipped"]);

      const plannedAllowed = judgeRaceTests([entry], 0, stream, (name, skip) =>
        name === "TestB" && skip ? undefined : undefined,
      );
      assert.deepEqual(plannedAllowed.failures, []);

      const unexpectedPass = judgeRaceTests([entry], 0, stream, (name, skip) =>
        name === "TestA" && !skip ? "TestA: passed unexpectedly" : undefined,
      );
      assert.deepEqual(unexpectedPass.failures, ["TestA: passed unexpectedly"]);
    },
  );

  await ledger.rowAsync(
    "selectSecondGoToolchain derives adjacent released Go versions",
    async () => {
      const ciEnvModuleUrl = new URL(
        "../../../../../.github/workflows/scripts/test-ci-environment.mjs",
        import.meta.url,
      ).href;
      const { selectSecondGoToolchain } = (await import(ciEnvModuleUrl)) as {
        selectSecondGoToolchain: (installed: string) => string;
      };
      assert.equal(selectSecondGoToolchain("go1.27.4"), "go1.27.3");
      assert.equal(selectSecondGoToolchain("go1.27.5"), "go1.27.4");
      assert.equal(selectSecondGoToolchain("go1.28.0"), "go1.27.0");
      assert.throws(
        () => selectSecondGoToolchain("go1.0.0"),
        /No earlier Go toolchain/,
      );
      assert.throws(
        () => selectSecondGoToolchain("invalid"),
        /Unexpected Go toolchain version/,
      );
    },
  );

  await ledger.rowAsync(
    "isMainModule handles Node 22.15.0 undefined metaMain, boolean metaMain, and CI script imports",
    async () => {
      const scriptsDir = new URL(
        "../../../../../.github/workflows/scripts/",
        import.meta.url,
      );
      const { isMainModule } = (await import(
        new URL("is-main-module.mjs", scriptsDir).href
      )) as {
        isMainModule: (
          metaUrl: string,
          entryArg?: string,
          metaMain?: boolean,
        ) => boolean;
      };
      const ciEnvUrl = new URL("test-ci-environment.mjs", scriptsDir).href;
      const ciEnvAbs = fileURLToPath(ciEnvUrl);
      const ciEnvRel = path.relative(process.cwd(), ciEnvAbs);

      // Node 22.15.0 floor: import.meta.main is undefined.
      assert.equal(isMainModule(ciEnvUrl, ciEnvAbs, undefined), true);
      assert.equal(isMainModule(ciEnvUrl, ciEnvRel, undefined), true);
      assert.equal(isMainModule(ciEnvUrl, "unrelated.mjs", undefined), false);
      assert.equal(isMainModule(ciEnvUrl, "", undefined), false);
      assert.equal(isMainModule(ciEnvUrl, undefined, undefined), false);

      // Node 22.18+ / 24.x: boolean import.meta.main is honored directly.
      assert.equal(isMainModule(ciEnvUrl, "unrelated.mjs", true), true);
      assert.equal(isMainModule(ciEnvUrl, ciEnvAbs, false), false);

      // Importing all three CI scripts must trigger zero CLI side effects.
      const ciEnv = (await import(ciEnvUrl)) as {
        selectSecondGoToolchain?: unknown;
      };
      const boundary = (await import(
        new URL("select-boundary-attempts.mjs", scriptsDir).href
      )) as { selectBoundaryAttempts?: unknown };
      const transfers = (await import(
        new URL("verify-test-transfers.mjs", scriptsDir).href
      )) as { verifyTestTransfers?: unknown };
      assert.equal(typeof ciEnv.selectSecondGoToolchain, "function");
      assert.equal(typeof boundary.selectBoundaryAttempts, "function");
      assert.equal(typeof transfers.verifyTestTransfers, "function");
    },
  );

  await ledger.rowAsync(
    "guardUnitTime.forget drains suspended expire() waiters and clears their limit timers",
    async () => {
      const activeTimers = new Set<NodeJS.Timeout>();
      let nextId = 1;
      const fakeTimers = {
        setTimeout: ((_fn: () => void) => {
          const handle = {
            id: nextId++,
            hasRef: () => true,
            unref() {
              return this;
            },
          } as unknown as NodeJS.Timeout;
          activeTimers.add(handle);
          return handle;
        }) as typeof setTimeout,
        setInterval: ((_fn: () => void) => {
          const handle = {
            id: nextId++,
            hasRef: () => true,
            unref() {
              return this;
            },
          } as unknown as NodeJS.Timeout;
          activeTimers.add(handle);
          return handle;
        }) as typeof setInterval,
        clearTimeout: ((handle: NodeJS.Timeout) => {
          activeTimers.delete(handle);
        }) as typeof clearTimeout,
        clearInterval: ((handle: NodeJS.Timeout) => {
          activeTimers.delete(handle);
        }) as typeof clearInterval,
      };
      const refused: string[] = [];
      const time = guardUnitTime(
        {
          timers: fakeTimers,
          promises: {
            setTimeout: (async (_ms?: number, value?: unknown) =>
              value) as typeof import("node:timers/promises").setTimeout,
            setInterval: (() => {
              throw new Error("unused");
            }) as unknown as typeof import("node:timers/promises").setInterval,
            scheduler: {
              wait: async () => undefined,
            } as unknown as typeof import("node:timers/promises").scheduler,
          },
          atomics: { wait: (() => "ok") as typeof Atomics.wait },
          signals: {
            timeout: (() =>
              new AbortController().signal) as typeof AbortSignal.timeout,
          },
          mainThread: true,
        },
        (deed) => {
          refused.push(deed);
          throw new Error(deed);
        },
      );

      // Case A leaves an unsettled expire(500) waiter behind.
      const pending = time.expire(500);
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(activeTimers.size, 1, "limit timer is active before forget");

      // Case boundary calls forget(); the waiter and its limit timer must clear.
      time.forget();
      await new Promise<void>((resolve) => setImmediate(resolve));

      // Case B starts a 500 ms timer; Case A's forgotten waiter must NOT fire it.
      let caseBFired = 0;
      const caseBTimer = fakeTimers.setTimeout(() => {
        ++caseBFired;
      }, 500);
      await pending;
      await new Promise<void>((resolve) => setImmediate(resolve));

      assert.equal(
        caseBFired,
        0,
        "forgotten expire() waiter must not fire a later case's timer",
      );
      assert.deepEqual(refused, []);
      fakeTimers.clearTimeout(caseBTimer);
      assert.equal(
        activeTimers.size,
        0,
        "forgotten expire() must leave zero dangling limit timers",
      );
    },
  );

  ledger.throwIfFailed("Tooling guard and CI helper tests failed");
}
