import { PluginBuildLockProtocol } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildLockProtocol";
import { TestProject } from "../../../../utils/src/TestProject";
import {
  acquirePluginBuildLock,
  assert,
  fs,
  inspectPluginBuildLock,
  path,
  releasePluginBuildLock,
  waitForPluginBinary,
} from "../../internal/source-build-unit";

/**
 * Verifies waitForPluginBinary times out on a live owner with a finite
 * duration.
 *
 * A live holder that never publishes must eventually hit the wait budget, but
 * elapsed time cannot authorize retirement of its still-running task. The error
 * names a finite duration while the original lease remains active.
 *
 * 1. Acquire a v3 lock owned by this process so inspection stays `active`.
 * 2. Call the wait loop with a zero timeout budget.
 * 3. Assert it throws a finite timeout without changing the held generation.
 * 4. Between polls, write successive compiler package lines over a period longer
 *    than the idle limit, then publish the binary. The wait must adopt it.
 * 5. Leave the diagnostic file in place without writing. Its earlier output cannot
 *    keep an unrelated wait alive.
 *
 * @evidence contracts/testing.md#behavioral-verification A real v3 lease remains active after refusal, and the ordinary stderr file grows between the waiter's polls. Publication comes after more than one idle window. After removing the binary, unchanged output must still time out.
 * @evidence contracts/testing.md#independent-expectations The case supplies the clock and the sleep, so it states the exact instant of each write, of the adoption and of the timeout. The original fence must survive, and the error names a finite duration and the requested plugin.
 * @evidence contracts/testing.md#distinguishing-cases An immediate timeout, ongoing output followed by publication, and earlier output with no further progress exercise the same generation without conflating time elapsed with lock retirement.
 * @evidence contracts/testing.md#execution-ownership An in-process unit that owns one tracked fixture and one v3 lease, which it releases in finally. It starts no compiler and waits for no real time.
 */
export const test_waitforpluginbinary_times_out_on_live_owner_with_finite_duration =
  () => {
    const root = TestProject.tmpdir("ttsc-lock-wait-");
    const lockDir = path.join(root, "entry.lock");
    const lease = acquirePluginBuildLock(lockDir);
    assert.notEqual(lease, null);
    if (lease === null) return;

    const binaryPath = path.join(root, "plugin.exe");
    const options = {
      binaryPath,
      lockDir,
      lockInfo: {
        label: "source plugin",
        pluginName: "wait-test",
        quiet: true,
      },
    };
    const timeoutMessage =
      /timed out after (\d+ms|\d+s|\d+m \d+s) waiting for source plugin "wait-test"/;
    try {
      assert.throws(
        () => waitForPluginBinary({ ...options, timeoutMs: 0 }),
        timeoutMessage,
      );
      const observation = inspectPluginBuildLock(lockDir);
      assert.equal(observation.state, "active");
      if (observation.state === "active")
        assert.deepEqual(observation.fence, {
          protocol: lease.protocol,
          generation: lease.generation,
        });

      const outputDirectory = path.join(
        PluginBuildLockProtocol.pluginBuildLockProtocolDir(lockDir),
        PluginBuildLockProtocol.PLUGIN_BUILD_LOCK_CURRENT_DIR,
        PluginBuildLockProtocol.PLUGIN_BUILD_LOCK_CAPTURE_DIR,
      );
      fs.mkdirSync(outputDirectory);
      const stderr = path.join(outputDirectory, "stderr");
      fs.writeFileSync(stderr, "");

      // The build writes one package every 400 ms of the supplied time.
      let clock = 0;
      let packages = 0;
      const time = {
        now: () => clock,
        sleep: (milliseconds: number) => {
          assert.ok(milliseconds > 0, "a poll must let time pass");
          clock += milliseconds;
          assert.ok(clock < 10_000, "the wait outlives every idle limit");
          for (; packages < 5 && clock >= (packages + 1) * 400; ++packages) {
            fs.appendFileSync(stderr, `example.com/package-${packages}\n`);
            if (packages === 4) fs.writeFileSync(binaryPath, "binary");
          }
        },
      };
      assert.deepEqual(
        waitForPluginBinary({ ...options, timeoutMs: 1_200 }, time),
        { outcome: "published" },
      );
      assert.equal(packages, 5);
      assert.equal(clock, 2_000);

      fs.unlinkSync(binaryPath);
      assert.throws(
        () => waitForPluginBinary({ ...options, timeoutMs: 100 }, time),
        /timed out after 100ms waiting for source plugin "wait-test"/,
      );
      assert.equal(clock, 2_100);
    } finally {
      releasePluginBuildLock(lockDir, lease);
    }
  };
