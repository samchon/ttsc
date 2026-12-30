import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { pluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/pluginBuildLock";
import { waitForPluginBinary } from "../../../../../packages/ttsc/src/plugin/internal/source/waitForPluginBinary";
import type { DirectoryLock } from "../../../../../packages/ttsc/src/system/lock/DirectoryLock";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredLock } from "../../internal/AuthoredLock";

/**
 * Verifies a long wait for another build tells the user every half minute, and
 * that its idle budget belongs to the caller and not to one call.
 *
 * A caller waits again after each release. If each call, or each new holder,
 * started a new budget, a key passed from holder to holder would keep it for
 * good.
 *
 * 1. Wait 100 seconds for a live holder: a line at 30, 60 and 90 seconds, then the
 *    timeout. A quiet wait writes none, and the holder keeps its lock.
 * 2. Write output of the holder's build at 50 and 90 seconds: the wait ends 100
 *    seconds after the last of it. What is no output of this holder does not
 *    count: a folder, a file behind a link, or a file beside the record of
 *    another holder.
 * 3. Begin a wait whose budget has run for 40 seconds, with earlier output, and
 *    change the holder at 50: it still ends at 100. A wait with 20 milliseconds
 *    left sleeps no longer.
 * 4. Publish the binary and release the lock between the wait's look at the binary
 *    and its look at the lock: the wait returns the binary. Wait without a
 *    lock: a published binary is returned, and without one the key is released
 *    at once (samchon/ttsc#421).
 *
 * @evidence contracts/testing.md#behavioral-verification The shipped wait runs against real leases; the case records each status line with the instant it was written and the instant of the timeout.
 * @evidence contracts/testing.md#independent-expectations The documented half minute and the supplied budget give every instant by hand.
 * @evidence contracts/testing.md#distinguishing-cases A quiet twin, instants before the first line and between two, a budget that began before the call, output from before and during the wait, and a second generation separate the rules. Each refused output changes at the instant at which the accepted one starts the budget anew.
 * @evidence contracts/testing.md#execution-ownership The clock, the sleep and the receiver of the lines are parameters, so no time passes. The case releases its leases and starts nothing.
 */
export function test_waitforpluginbinary_reports_the_wait_and_shares_its_budget(): void {
  const root = TestProject.tmpdir("ttsc-lock-status-");
  const lock = pluginBuildLock(path.join(root, "entry"));
  let lease = AuthoredLock.acquire(lock);
  let clock = 0;
  const written: [number, string][] = [];
  const asked: number[] = [];
  const binary = path.join(root, "plugin");
  const wait = (
    options: Partial<Parameters<typeof waitForPluginBinary>[0]> & {
      quiet: boolean;
    },
    slept: () => void = () => undefined,
  ) =>
    waitForPluginBinary(
      {
        binaryPath: binary,
        lock: options.lock ?? lock,
        lockInfo: {
          label: "source plugin",
          pluginName: "wait-test",
          quiet: options.quiet,
        },
        timeoutMs: options.timeoutMs ?? 100_000,
        idle: options.idle,
      },
      {
        now: () => clock,
        // A busy machine wakes the waiter late.
        sleep: (milliseconds) => {
          asked.push(milliseconds);
          clock += 5_000;
          assert.ok(clock <= 200_000, "the wait outlives its budget");
          slept();
        },
      },
      (line) => written.push([clock, line]),
    );

  try {
    assert.throws(() => wait({ quiet: false }), /timed out after 1m 40s/);
    assert.equal(clock, 100_000);
    assert.deepEqual(
      written.map(([instant]) => instant),
      [30_000, 60_000, 90_000],
    );
    for (const [index, elapsed] of ["30s", "1m 0s", "1m 30s"].entries()) {
      const line = written[index]![1];
      assert.ok(
        line.startsWith(
          `ttsc: waiting for source plugin "wait-test" cache lock after ${elapsed}; `,
        ),
        line,
      );
      assert.ok(line.includes(`pid ${process.pid} on `), line);
      assert.ok(line.endsWith("\n"), line);
    }

    clock = 0;
    written.length = 0;
    assert.throws(() => wait({ quiet: true }), /timed out/);
    assert.deepEqual(written, []);
    assert.equal(
      AuthoredLock.holder(lock),
      lease.generation,
      "a timeout retires no live holder",
    );

    // Go's output is written below the generation that runs it.
    const output = path.join(lease.directory, "go-build-output", "stderr");
    fs.mkdirSync(path.dirname(output));
    fs.writeFileSync(output, "example.com/first\n");
    clock = 0;
    assert.throws(
      () =>
        wait({ quiet: true }, () => {
          if (clock === 50_000 || clock === 90_000)
            fs.appendFileSync(output, "example.com/next\n");
        }),
      /timed out after 1m 40s/,
    );
    assert.equal(clock, 190_000, "new output starts the budget anew");
    ignoresForeignOutput(root, wait, () => (clock = 0));

    clock = 40_000;
    const idle: { lastProgressAt: number; generation?: string } = {
      lastProgressAt: 0,
    };
    const first = lease.generation;
    assert.throws(
      () =>
        wait({ idle, quiet: true }, () => {
          if (clock !== 50_000) return;
          assert.equal(lock.release(lease), true);
          lease = AuthoredLock.acquire(lock);
        }),
      /timed out after 1m 40s/,
    );
    assert.equal(clock, 100_000);
    assert.notEqual(lease.generation, first);
    assert.equal(idle.generation, lease.generation);

    asked.length = 0;
    assert.throws(() => wait({ quiet: true, timeoutMs: 20 }), /timed out/);
    assert.deepEqual(asked, [20], "the wait does not sleep past its budget");

    assert.deepEqual(
      wait({
        quiet: true,
        lock: {
          directory: lock.directory,
          inspect: () => {
            fs.writeFileSync(binary, "");
            assert.equal(lock.release(lease), true);
            return lock.inspect();
          },
        },
      }),
      { outcome: "published" },
    );

    // No lock is left.
    asked.length = 0;
    assert.deepEqual(wait({ quiet: true }), { outcome: "published" });
    fs.unlinkSync(binary);
    assert.deepEqual(wait({ quiet: true }), { outcome: "released" });
    assert.deepEqual(asked, [], "a free key is not waited for");
  } finally {
    lock.release(lease);
  }
}

/** Wait beside a build whose capture folder holds no output of its own. */
function ignoresForeignOutput(
  root: string,
  wait: (
    options: { lock: DirectoryLock; quiet: boolean },
    slept: () => void,
  ) => unknown,
  start: () => void,
): void {
  const grow = (file: string): void => fs.appendFileSync(file, "a line\n");
  for (const [name, prepare] of Object.entries<
    (lock: DirectoryLock, capture: string) => () => void
  >({
    folder: (_lock, capture) => {
      fs.mkdirSync(capture);
      return () => fs.mkdirSync(path.join(capture, "stderr"));
    },
    link: (_lock, capture) => {
      const elsewhere = path.join(root, "elsewhere");
      fs.mkdirSync(elsewhere);
      fs.symlinkSync(elsewhere, capture, "junction");
      return () => grow(path.join(elsewhere, "stderr"));
    },
    record: (lock, capture) => {
      fs.mkdirSync(capture);
      AuthoredLock.rewriteOwner(lock, { generation: "0".repeat(32) });
      return () => grow(path.join(capture, "stderr"));
    },
  })) {
    const lock = pluginBuildLock(path.join(root, name));
    const lease = AuthoredLock.acquire(lock);
    try {
      const change = prepare(
        lock,
        path.join(lease.directory, "go-build-output"),
      );
      let sleeps = 0;
      start();
      // The fake clock moves five seconds for each sleep.
      assert.throws(
        () =>
          wait({ lock, quiet: true }, () => {
            if (++sleeps === 10) change();
          }),
        /timed out after 1m 40s/,
        name,
      );
      assert.equal(sleeps, 20, `${name}: no output of this build`);
    } finally {
      lock.release(lease);
    }
  }
}
