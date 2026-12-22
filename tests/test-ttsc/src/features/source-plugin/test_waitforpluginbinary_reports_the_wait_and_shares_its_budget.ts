import assert from "node:assert/strict";
import path from "node:path";

import { acquirePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/acquirePluginBuildLock";
import { releasePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/releasePluginBuildLock";
import { waitForPluginBinary } from "../../../../../packages/ttsc/src/plugin/internal/source/waitForPluginBinary";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a long wait for another build tells the user every half minute, and
 * that its idle budget belongs to the caller and not to one call.
 *
 * A caller waits again after each release. If each call, or each new holder,
 * started a new budget, a key passed from holder to holder would keep it for
 * good.
 *
 * 1. Wait 100 seconds for a live holder: a line at 30, 60 and 90 seconds, then the
 *    timeout. A quiet wait writes none.
 * 2. Begin a wait whose budget has run for 40 seconds, and change the holder at 50:
 *    it still ends at 100.
 *
 * @evidence contracts/testing.md#behavioral-verification The shipped wait runs against real leases; the case records each status line with the instant it was written and the instant of the timeout.
 * @evidence contracts/testing.md#independent-expectations The documented half minute and the supplied budget give every instant by hand.
 * @evidence contracts/testing.md#distinguishing-cases A quiet twin, instants before the first line and between two, a budget that began before the call and a second generation separate the rules.
 * @evidence contracts/testing.md#execution-ownership The clock, the sleep and the receiver of the lines are parameters, so no time passes. The case releases its leases and starts nothing.
 */
export function test_waitforpluginbinary_reports_the_wait_and_shares_its_budget(): void {
  const root = TestProject.tmpdir("ttsc-lock-status-");
  const lockDir = path.join(root, "entry.lock");
  const acquire = () => {
    const lease = acquirePluginBuildLock(lockDir);
    assert.ok(lease);
    return lease;
  };
  let lease = acquire();
  let clock = 0;
  const written: [number, string][] = [];
  const wait = (
    options: Partial<Parameters<typeof waitForPluginBinary>[0]> & {
      quiet: boolean;
    },
    slept: () => void = () => undefined,
  ) =>
    waitForPluginBinary(
      {
        binaryPath: path.join(root, "plugin"),
        lockDir,
        lockInfo: {
          label: "source plugin",
          pluginName: "wait-test",
          quiet: options.quiet,
        },
        timeoutMs: 100_000,
        idle: options.idle,
      },
      {
        now: () => clock,
        // A busy machine wakes the waiter late.
        sleep: () => {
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

    clock = 40_000;
    const idle: { lastProgressAt: number; generation?: string } = {
      lastProgressAt: 0,
    };
    const first = lease.generation;
    assert.throws(
      () =>
        wait({ idle, quiet: true }, () => {
          if (clock !== 50_000) return;
          releasePluginBuildLock(lockDir, lease);
          lease = acquire();
        }),
      /timed out after 1m 40s/,
    );
    assert.equal(clock, 100_000);
    assert.notEqual(lease.generation, first);
    assert.equal(idle.generation, lease.generation);
  } finally {
    releasePluginBuildLock(lockDir, lease);
  }
}
