import { TestProject } from "@ttsc/testing";

import {
  assert,
  createFakeGoBinary,
  createSourcePluginWorkerScript,
  fakeLocalGoEnvironment,
  fs,
  path,
  spawnSourcePluginWorker,
  waitForCondition,
  waitForSourcePluginWaiter,
} from "../../../../internal/ttsc/internal/source-build";

/**
 * Verifies buildSourcePlugin waiter reuses the binary a holder publishes as it
 * releases.
 *
 * The waiter must reuse the holder's binary after observing its live lock.
 * Issue #421 records the invalid abandonment report during ordinary release.
 *
 * 1. Start a holder worker whose fake `go build` writes a barrier file and blocks;
 *    start a waiter on the same cache key once the barrier exists.
 * 2. Release the holder after the waiter tells that it found the key held. The
 *    holder publishes and exits 0.
 * 3. Assert both workers exit 0 and print the same binary path.
 * 4. Assert the holder built once and the waiter did not build or report an
 *    abandoned lock.
 *
 * @evidence contracts/testing.md#behavioral-verification Both real workers must succeed and return one binary path with the literal published bytes; the waiter must have no build invocation, cold-build banner or abandoned-lock diagnostic.
 * @evidence contracts/testing.md#independent-expectations The fixture prescribes the same literal published bytes for the two processes. The lock records the identity of the holder and its generation, and the waiter tells its own pid when the builder makes it wait. The two invocation logs expose an extra build even when the pathname matches.
 * @evidence contracts/testing.md#distinguishing-cases Publication during normal release is the positive handoff, with negative build/banner/abandonment/invalid-age controls; the failure-side twin separately owns reacquisition after a failed payload.
 * @evidence contracts/testing.md#execution-ownership runNativePluginBoundary invokes this named async export on Linux x64 (7.1) via runCandidateBoundaries, starting real holder/waiter processes invoking the built workspace builder and scripted Go admission fixture, then observing actual statuses/signals and publication bytes; real Go semantics/packed installation are not certified.
 * @evidence contracts/e2e.md#necessary-boundary Cross-process publication visibility must connect ordinary lease release to the waiting builder without misclassifying abandonment or duplicating payload work; pure result equality cannot establish the no-build process behavior.
 * @evidence contracts/e2e.md#shared-execution One source tree, worker script, cache key and fixture compiler serve both roles; only the holder produces the binary, and the waiter process is the consumer whose absence of build is asserted.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity A private cache and release barrier hold the exact generation until the waiter has found the key held. Body, release and worker failures aggregate. Worker results settle on direct close. A separate unknown-close deadline leaves owned inputs retained and establishes no descendant closure.
 * @evidence contracts/e2e.md#preserved-coverage Same path, literal bytes, both statuses and every negative waiter log/diagnostic assertion remain here; the invocation log, not pathname equality alone, distinguishes reuse from rebuilding.
 */
export const test_buildsourceplugin_waiter_reuses_binary_published_during_release =
  async () => {
    const root = TestProject.tmpdir("ttsc-lock-publish-");
    TestProject.retainTemporaryDirectory(
      root,
      "publication worker graph may outlive its close deadline",
    );
    const plugin = path.join(root, "plugin");
    writePluginSource(plugin);
    const fakeGo = createFakeGoBinary(root);
    const environment = fakeLocalGoEnvironment(root);
    const cache = path.join(root, "cache");
    const script = createSourcePluginWorkerScript({
      cacheDir: cache,
      pluginName: "lock-publish-race",
      root,
      source: plugin,
    });

    const holderBarrier = path.join(root, "holder-building.txt");
    const holderRelease = path.join(root, "holder-release.txt");
    const holderLog = path.join(root, "holder-go.log");
    const waiterLog = path.join(root, "waiter-go.log");

    const workers: Array<ReturnType<typeof spawnSourcePluginWorker>> = [];
    const failures: unknown[] = [];
    let holderPid: number | undefined;
    let waiterPid: number | undefined;
    try {
      const holder = spawnSourcePluginWorker({
        env: {
          ...environment,
          FAKE_GO_BUILD_BARRIER_FILE: holderBarrier,
          FAKE_GO_BUILD_RELEASE_FILE: holderRelease,
          FAKE_GO_INVOCATION_LOG: holderLog,
        },
        goBinary: fakeGo,
        observePid: (pid) => {
          holderPid = pid;
        },
        script,
      });
      workers.push(holder);
      void holder.catch(() => undefined);
      await waitForCondition(
        () => fs.existsSync(holderBarrier),
        "the holder to enter its go build while owning the lock",
      );

      const waiter = spawnSourcePluginWorker({
        env: { ...environment, FAKE_GO_INVOCATION_LOG: waiterLog },
        goBinary: fakeGo,
        observePid: (pid) => {
          waiterPid = pid;
        },
        script,
      });
      workers.push(waiter);
      void waiter.catch(() => undefined);
      await waitForSourcePluginWaiter({
        project: root,
        cache,
        holderPid,
        waiterPid,
      });
      assert.match(fs.readFileSync(waiterLog, "utf8"), /^env -json/m);
      fs.writeFileSync(holderRelease, "release\n", "utf8");

      const [holderResult, waiterResult] = await Promise.all([holder, waiter]);

      assert.equal(holderResult.signal, null, "holder terminated by signal");
      assert.equal(holderResult.status, 0, holderResult.stderr);
      assert.equal(waiterResult.signal, null, "waiter terminated by signal");
      assert.equal(waiterResult.status, 0, waiterResult.stderr);
      const holderBinary = holderResult.stdout.trim();
      const waiterBinary = waiterResult.stdout.trim();
      assert.equal(waiterBinary, holderBinary);
      assert.equal(
        fs.readFileSync(waiterBinary, "utf8"),
        "fake plugin binary\n",
      );
      assert.equal(
        fs.readFileSync(holderLog, "utf8").match(/^build /gm)?.length,
        1,
      );
      assert.doesNotMatch(fs.readFileSync(waiterLog, "utf8"), /^build /m);
      assert.doesNotMatch(waiterResult.stderr, /building source plugin/);
      assert.doesNotMatch(waiterResult.stderr, /reclaiming abandoned/);
      assert.doesNotMatch(waiterResult.stderr, /Infinitym|NaNs/);
    } catch (error) {
      failures.push(error);
    } finally {
      for (const releaseFile of [holderRelease]) {
        try {
          fs.writeFileSync(releaseFile, "release\n", "utf8");
        } catch (error) {
          failures.push(error);
        }
      }
      for (const outcome of await Promise.allSettled(workers)) {
        if (outcome.status === "rejected" && !failures.includes(outcome.reason))
          failures.push(outcome.reason);
      }
    }
    if (failures.length)
      throw new AggregateError(
        failures,
        "publication handoff or worker cleanup failed",
      );
  };

function writePluginSource(root: string): void {
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(
    path.join(root, "go.mod"),
    "module example.com/plugin\n\ngo 1.26\n",
    "utf8",
  );
  fs.writeFileSync(path.join(root, "main.go"), "package main\n", "utf8");
  for (const file of [
    "vendor/local/value.go",
    "lib/helper.go",
    "dist/generated.go",
    "build/generated.go",
  ]) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), "package main\n", "utf8");
  }
}
