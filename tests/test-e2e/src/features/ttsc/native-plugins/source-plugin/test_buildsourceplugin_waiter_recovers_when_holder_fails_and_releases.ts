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
 * Verifies buildSourcePlugin waiter recovers when the holder fails and
 * releases.
 *
 * End-to-end pin for issue #421: a holder whose `go build` throws releases the
 * generation in its `finally`, and the waiting process then observes no
 * `current` generation. The old inspector classified that release as an
 * infinitely old abandoned lock and printed `reclaiming abandoned ... Infinitym
 * NaNs old`. The waiter must instead treat the free key as a routine handoff:
 * reacquire it, run the build itself, and publish the one usable binary.
 *
 * 1. Start a holder worker whose fake `go build` writes a barrier file, then
 *    blocks until released, then exits non-zero.
 * 2. Start a waiter for the same key. Release the holder after the waiter tells
 *    that it found the key held, while the holder's generation still stands.
 * 3. Require one failing build, one successful build and the waiter's bytes.
 * 4. Assert the waiter's stderr never reports reclaiming an abandoned lock and
 *    never contains the `Infinitym NaNs` malformation.
 *
 * @evidence contracts/testing.md#behavioral-verification A failed holder must exit 1 with its build error; the waiter must acquire after release, perform its own build and publish the literal stub binary without abandonment or malformed age diagnostics.
 * @evidence contracts/testing.md#independent-expectations The fixture prescribes exit 1 for the holder and literal binary bytes for the successful waiter. The lock records the identity of the holder and its generation, and the waiter tells its own pid when the builder makes it wait. Tool invocation logs expose exactly one build attempt per role.
 * @evidence contracts/testing.md#distinguishing-cases Holder status1/build-error, waiter publication/build log and negative abandonment/Infinitym/NaNs diagnostics retain the failure-side handoff. Holder never-published and orphan removal are not separately asserted; the publication twin owns different controls.
 * @evidence contracts/testing.md#execution-ownership runNativePluginBoundary invokes this named async export on Linux x64 (7.1) via runCandidateBoundaries, starting two real Node workers invoking the built workspace builder and scripted Go admission tool. Result/status/signal and publication/log observations are actual; the script does not certify real Go semantics or packed installation.
 * @evidence contracts/e2e.md#necessary-boundary Separate process liveness and concurrent lock visibility are necessary to distinguish released current from abandonment while a waiter retries; a single-process predicate cannot exercise this handoff.
 * @evidence contracts/e2e.md#shared-execution Holder and waiter share one module, worker script, fake tool and cache key. Their two process lifetimes are required conflicting roles; failed holder work requires one waiter build instead of a reusable publication.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity A private cache and release barrier hold the exact generation until the waiter has found the key held. Body, release and worker failures aggregate. Worker results settle on direct close. A separate unknown-close deadline leaves the owned inputs retained and establishes no descendant closure.
 * @evidence contracts/e2e.md#preserved-coverage Every original holder status/error, waiter status/bytes, invocation and negative diagnostic assertion remains here; no claim is made that the fake artifact proves contributor compilation or that fixture compilation verifies real Go code.
 */
export const test_buildsourceplugin_waiter_recovers_when_holder_fails_and_releases =
  async () => {
    const root = TestProject.tmpdir("ttsc-lock-handoff-");
    TestProject.retainTemporaryDirectory(
      root,
      "holder-failure worker graph may outlive its close deadline",
    );
    const plugin = path.join(root, "plugin");
    writePluginSource(plugin);
    const fakeGo = createFakeGoBinary(root);
    const environment = fakeLocalGoEnvironment(root);
    const cache = path.join(root, "cache");
    const script = createSourcePluginWorkerScript({
      cacheDir: cache,
      pluginName: "lock-release-race",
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
          FAKE_GO_BUILD_EXIT_CODE: "1",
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
      assert.equal(holderResult.status, 1, holderResult.stderr);
      assert.match(holderResult.stderr, /go build" failed/);
      assert.equal(waiterResult.signal, null, "waiter terminated by signal");
      assert.equal(waiterResult.status, 0, waiterResult.stderr);
      const binary = waiterResult.stdout.trim();
      assert.equal(fs.readFileSync(binary, "utf8"), "fake plugin binary\n");
      assert.match(waiterResult.stderr, /building source plugin/);
      assert.equal(
        fs.readFileSync(holderLog, "utf8").match(/^build /gm)?.length,
        1,
      );
      assert.equal(
        fs.readFileSync(waiterLog, "utf8").match(/^build /gm)?.length,
        1,
      );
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
        "holder failure handoff or worker cleanup failed",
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
