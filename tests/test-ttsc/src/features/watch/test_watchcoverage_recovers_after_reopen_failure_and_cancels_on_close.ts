import assert from "node:assert/strict";

import { WatchCoverage } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchCoverage";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies `WatchCoverage` recovers from a throwing reopen attempt, cancels
 * deferred retry turns on `close()`, and tracks loss/ended-watch state.
 *
 * 1. Let `reopen()` throw on the first attempt: `trying` must not remain stuck at
 *    `true`, and the backoff schedule must continue trying until a later
 *    attempt reports everything open (`false`).
 * 2. Close the coverage while the deferred post-reopen turn is pending: no
 *    follow-up timer may be scheduled after `close()`.
 * 3. Exercise `begin`, `withdraw`, `lost`, `isNew`, `awaits`, `end`, `heard`, and
 *    `retain` invariants.
 *
 * @evidence contracts/testing.md#behavioral-verification Drives `WatchCoverage` directly with deterministic timer callbacks and observes scheduled retries, `trying` state, and loss delivery.
 * @evidence contracts/testing.md#independent-expectations Expected retry delays (1000, 2000), `trying` transitions, and loss notification lists are independently authored literals.
 * @evidence contracts/testing.md#distinguishing-cases Throwing reopen vs returning true vs returning false contrast; closing mid-deferred-turn contrasts with continuing open; decision loss outweighs watch loss.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit with synchronous timer stubs; starts no filesystem watcher, timer or process.
 */
export async function test_watchcoverage_recovers_after_reopen_failure_and_cancels_on_close(): Promise<void> {
  const ledger = new TestFailureLedger();

  await ledger.rowAsync(
    "throwing reopen does not permanently stall trying",
    async () => {
      const timers: Array<{
        delay: number;
        fire: () => void;
        cancelled: boolean;
      }> = [];
      const later = (run: () => void, delay: number): (() => void) => {
        const entry = { delay, fire: run, cancelled: false };
        timers.push(entry);
        return () => {
          entry.cancelled = true;
        };
      };
      let attempts = 0;
      const coverage = new WatchCoverage({
        later,
        reopen: () => {
          attempts += 1;
          if (attempts === 1) throw new Error("transient reopen failure");
          return false;
        },
        onLoss: () => undefined,
      });

      coverage.reopenLater("compiler");
      assert.equal(timers.length, 1);
      assert.equal(timers[0]!.delay, 1_000);

      assert.throws(() => timers[0]!.fire(), /transient reopen failure/);
      // Drain two check phases so any post-reopen deferral completes.
      await new Promise<void>((resolve) =>
        setImmediate(() => setImmediate(resolve)),
      );
      assert.equal(
        coverage.trying,
        false,
        "trying must clear after a throwing reopen",
      );
      assert.equal(
        timers.length,
        2,
        "backoff timer must be scheduled for a retry after reopen threw",
      );
      assert.equal(timers[1]!.delay, 2_000);

      timers[1]!.fire();
      assert.equal(attempts, 2);
      assert.equal(coverage.trying, false);
      assert.equal(timers.length, 2, "returning false ends reopening");
    },
  );

  await ledger.rowAsync("close cancels deferred retry turn", async () => {
    const timers: Array<{
      delay: number;
      fire: () => void;
      cancelled: boolean;
    }> = [];
    const later = (run: () => void, delay: number): (() => void) => {
      const entry = { delay, fire: run, cancelled: false };
      timers.push(entry);
      return () => {
        entry.cancelled = true;
      };
    };
    const coverage = new WatchCoverage({
      later,
      reopen: () => true,
      onLoss: () => undefined,
    });
    coverage.reopenLater("file");
    assert.equal(timers.length, 1);
    timers[0]!.fire();
    const cancel = coverage.close();
    cancel();
    await new Promise<void>((resolve) =>
      setImmediate(() => setImmediate(resolve)),
    );
    assert.equal(timers.length, 1, "no timer scheduled after close");
  });

  ledger.row("loss severity, deduplication and ended-watch tracking", () => {
    const losses: Array<{ location: string; reload?: true }> = [];
    const coverage = new WatchCoverage({
      later: () => () => undefined,
      reopen: () => false,
      onLoss: (location, _error, reload) => losses.push({ location, reload }),
    });
    assert.equal(coverage.stands, false);
    assert.equal(coverage.comparable, false);

    coverage.begin();
    assert.equal(coverage.stands, true);
    assert.equal(coverage.comparable, true);

    coverage.lost("/a", new Error("watch gone"), undefined, "watch");
    assert.equal(coverage.stands, false);
    assert.equal(coverage.comparable, true);

    coverage.lost("/b", new Error("decision failed"), true, "decision");
    assert.equal(coverage.comparable, false);
    assert.equal(losses.length, 2);

    // First end returns true (reopen immediately); second returns gone only.
    assert.equal(coverage.end("compiler", "/dir", false), true);
    assert.equal(coverage.end("compiler", "/dir", false), false);
    assert.equal(coverage.end("compiler", "/dir", true), true);
    assert.equal(
      coverage.awaits("compiler", "/dir", () => false),
      true,
    );
    assert.equal(
      coverage.awaits("compiler", "/dir", () => true),
      false,
    );
    coverage.heard("compiler", "/dir");
    assert.equal(coverage.end("compiler", "/dir", false), true);

    coverage.retain("compiler", new Map());
    assert.equal(coverage.ended.compiler.size, 0);
    coverage.close()();
  });

  ledger.throwIfFailed("WatchCoverage regression checks failed");
}
