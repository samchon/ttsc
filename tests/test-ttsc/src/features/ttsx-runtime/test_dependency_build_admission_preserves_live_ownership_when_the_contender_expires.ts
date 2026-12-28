import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { LockHolder } from "../../../../../packages/ttsc/src/internal/LockHolder";
import { LockRecord } from "../../../../../packages/ttsc/src/internal/LockRecord";
import { DependencyBuildAdmission } from "../../../../../packages/ttsc/src/launcher/internal/runtime/DependencyBuildAdmission";
import { ttsxLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/ttsxLock";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredLock } from "../../internal/AuthoredLock";

/**
 * Verifies a contender's expired deadline never retires a live dependency-build
 * owner.
 *
 * A contender's deadline cannot authorize retiring a demonstrably live owner.
 * The actual source operations acquire a lease for this still-running process,
 * then expire both passive observation and full builder admission against it.
 *
 * 1. Acquire a real lease for this live process and inspect it as active. Expire
 *    passive waiting and full builder admission with one-millisecond and zero
 *    budgets and require timeout errors, an unreached builder and an unchanged
 *    lock state.
 * 2. Require negative, NaN and infinite budgets to throw RangeError, then release
 *    the lease and require the next wait to report it released.
 * 3. Publish the build before the lock is taken, while a waiter pauses and with
 *    the release itself: nobody builds it again. Let a builder succeed and
 *    fail: it holds the lock only while it works, and no thread renews it. Take
 *    its lock meanwhile, as a waiter in another container does after two
 *    minutes, and build as well: both builds are valid, whichever ends last,
 *    and the first builder does not free the second one's lock
 *    (samchon/ttsc#2896).
 * 4. Leave the lock of an ended holder: a waiter names its generation, and a
 *    builder takes it over. Refuse and break the lock's place, also while it is
 *    used. A waiter says so at once, the build still runs, and its renewal ends
 *    without moving a refused lock.
 *
 * @evidence contracts/testing.md#behavioral-verification Actual DependencyBuildAdmission.wait and run throw for a live held generation. Inspection retains its generation and no build callback executes. A supplied renewal records the end of a builder whose release was refused.
 * @evidence contracts/testing.md#independent-expectations Ownership is supplied by a successfully acquired lease of this live test process, independently of the contender's elapsed budget. A deadline restricts waiting rather than proving death; the acquired generation must remain unchanged until its owner releases it.
 * @evidence contracts/testing.md#distinguishing-cases Passive wait and full acquisition both expire with a positive short budget; zero-budget acquisition cannot invoke its builder; negative and nonfinite budgets reject. Explicit normal release changes the observation to released. A publication appears at each of the three moments a contender reads the cache, and an ended holder stands beside the live ones. A builder that lost its lock publishes after its successor and before it.
 * @evidence contracts/testing.md#execution-ownership This named source-unit entry directly invokes authored admission and lease operations over an isolated temporary filesystem. It builds no artifact, installs no consumer and starts no product host; its current PID is already alive rather than a fabricated liveness stub.
 */
export function test_dependency_build_admission_preserves_live_ownership_when_the_contender_expires(): void {
  const root = TestProject.tmpdir("dependency-admission-live-");
  const cacheDir = path.join(root, "cache");
  const metaPath = path.join(root, "cache.json");
  const lockDir = path.join(root, "lock");
  const contended = ttsxLock(lockDir);
  const lease = AuthoredLock.acquire(contended);
  const held = contended.inspect();
  assert.ok(held.state === "active", held.state);
  assert.equal(held.generation, lease.generation);
  let builds = 0;
  try {
    assert.throws(
      () => DependencyBuildAdmission.wait(cacheDir, metaPath, lockDir, 1),
      /dependency build admission timed out.*holding generation was not retired/,
    );
    assert.deepEqual(contended.inspect(), held);
    assert.throws(
      () =>
        DependencyBuildAdmission.run(
          cacheDir,
          metaPath,
          lockDir,
          () => {
            ++builds;
            throw new Error("a contender must not reach its builder");
          },
          1,
        ),
      /dependency build admission timed out.*holding generation was not retired/,
    );
    assert.equal(builds, 0);
    assert.deepEqual(contended.inspect(), held);
    assert.throws(
      () =>
        DependencyBuildAdmission.run(
          cacheDir,
          metaPath,
          lockDir,
          () => {
            ++builds;
            throw new Error("a zero-budget contender must not build");
          },
          0,
        ),
      /dependency build admission timed out/,
    );
    assert.equal(builds, 0);
    for (const budget of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(
        () =>
          DependencyBuildAdmission.wait(cacheDir, metaPath, lockDir, budget),
        RangeError,
      );
      assert.throws(
        () =>
          DependencyBuildAdmission.run(
            cacheDir,
            metaPath,
            lockDir,
            () => {
              throw new Error("an invalid-budget contender must not build");
            },
            budget,
          ),
        RangeError,
      );
    }
    assert.deepEqual(contended.inspect(), held);
  } finally {
    assert.equal(contended.release(lease), true);
  }
  assert.deepEqual(
    DependencyBuildAdmission.wait(cacheDir, metaPath, lockDir, 1),
    {
      outcome: "released",
    },
  );

  // 3. A build that another process published is used, whenever it appears.
  const base = TestProject.physicalPath(root);
  let place = 0;
  const open = () => {
    const directory = path.join(base, `case-${++place}`);
    const cache = path.join(directory, "cache");
    const marker = path.join(directory, "cache.json");
    const lockDir = path.join(directory, "lock");
    const lock = ttsxLock(lockDir);
    fs.mkdirSync(cache, { recursive: true });
    /** What the build of one generation returns and publishes. */
    const publication = (generation: string) => {
      const emitDir = path.join(cache, `gen-${generation}`);
      const output = path.join(emitDir, "index.js");
      const built = {
        emitDir,
        outputs: ["index.js"],
        emittedSources: { [output]: [path.join(directory, "index.ts")] },
        emittedProjectMarkers: undefined,
        emittedSourceProofFailures: undefined,
        moduleOptions: { module: "commonjs" },
        rootDir: directory,
      };
      const publish = (): typeof built => {
        fs.mkdirSync(emitDir);
        fs.writeFileSync(output, "exports.value = 1;\n");
        fs.writeFileSync(marker, JSON.stringify({ ...built, generation }));
        return built;
      };
      return { built, publish };
    };
    const { built, publish } = publication(String(place).padStart(32, "0"));
    const run = (
      build: () => typeof built,
      canChange?: (directory: string) => boolean,
    ) =>
      DependencyBuildAdmission.run(
        cache,
        marker,
        lockDir,
        build,
        1_000,
        canChange,
      );
    const state = () => lock.inspect().state;
    /** Calls `act` once, between the read of the cache and that of the lock. */
    const between = (act: () => void) => {
      let acted = false;
      return (location: string): boolean => {
        if (!acted && location === path.join(lockDir, "current")) {
          acted = true;
          act();
        }
        return true;
      };
    };
    return {
      between,
      built,
      cache,
      lock,
      lockDir,
      marker,
      publication,
      publish,
      run,
      state,
    };
  };
  const unneeded = (): never => {
    throw new Error("the published build is enough");
  };

  const ready = open();
  ready.publish();
  assert.deepEqual(ready.run(unneeded), ready.built);
  assert.equal(fs.existsSync(ready.lockDir), false, "a hit takes no lock");

  const raced = open();
  assert.deepEqual(
    raced.run(unneeded, raced.between(raced.publish)),
    raced.built,
    "published just before the lock was taken",
  );
  assert.equal(raced.state(), "released");

  const awaited = open();
  const peer = AuthoredLock.acquire(awaited.lock);
  let pauses = 0;
  assert.deepEqual(
    DependencyBuildAdmission.wait(
      awaited.cache,
      awaited.marker,
      awaited.lockDir,
      1_000,
      undefined,
      () => {
        if (++pauses === 2) awaited.publish();
      },
    ),
    { outcome: "built", built: awaited.built },
  );
  assert.equal(pauses, 2);
  assert.equal(awaited.state(), "active", "a waiter ends no peer");
  assert.equal(awaited.lock.release(peer), true);

  const finished = open();
  const last = AuthoredLock.acquire(finished.lock);
  assert.deepEqual(
    DependencyBuildAdmission.wait(
      finished.cache,
      finished.marker,
      finished.lockDir,
      1_000,
      finished.between(() => {
        finished.publish();
        finished.lock.release(last);
      }),
    ),
    { outcome: "built", built: finished.built },
    "published and released after the cache was read",
  );

  // The builder holds the lock while it works, and never after it.
  const fresh = open();
  let threads = 0;
  assert.deepEqual(
    fresh.run(() => {
      const own = AuthoredLock.holder(fresh.lock);
      assert.ok(own);
      // This starts a thread only for a lock that no thread renews yet.
      LockHolder.sustain(fresh.lockDir, own, () => {
        ++threads;
        return () => undefined;
      });
      return fresh.publish();
    }),
    fresh.built,
  );
  assert.equal(threads, 1, "a build starts no thread that renews its lock");
  assert.equal(fresh.state(), "released");
  const failing = open();
  const failure = new Error("the build failed");
  assert.throws(
    () =>
      failing.run(() => {
        assert.equal(failing.state(), "active");
        throw failure;
      }),
    failure,
  );
  assert.equal(failing.state(), "released");

  // Its lock is taken while it builds. The second builder ends within the first
  // build, or publishes after it.
  for (const nested of [true, false]) {
    const doubled = open();
    const second = doubled.publication("e".repeat(32));
    const successors: { generation: string }[] = [];
    assert.deepEqual(
      doubled.run(() => {
        const own = AuthoredLock.holder(doubled.lock);
        assert.ok(own);
        assert.equal(doubled.lock.reclaim(own), "retired");
        if (nested) assert.deepEqual(doubled.run(second.publish), second.built);
        else successors.push(AuthoredLock.acquire(doubled.lock));
        return doubled.publish();
      }),
      doubled.built,
    );
    for (const successor of successors) {
      assert.equal(
        AuthoredLock.holder(doubled.lock),
        successor.generation,
        "a builder frees no lock but its own",
      );
      second.publish();
      assert.equal(doubled.lock.release(successor), true);
    }
    assert.equal(doubled.state(), "released");
    const last = nested ? doubled : second;
    assert.deepEqual(doubled.run(unneeded), last.built);
    for (const { built } of [doubled, second])
      assert.equal(
        fs.readFileSync(path.join(built.emitDir, "index.js"), "utf8"),
        "exports.value = 1;\n",
      );
  }

  // 4. The lock of an ended holder is taken over by its exact generation.
  const orphaned = open();
  const lost = AuthoredLock.abandon(orphaned.lock);
  const observed = DependencyBuildAdmission.wait(
    orphaned.cache,
    orphaned.marker,
    orphaned.lockDir,
    1_000,
  );
  assert.ok(observed.outcome === "abandoned", observed.outcome);
  assert.equal(observed.generation, lost);
  assert.match(observed.reason, /^pid 2147483646 on .* is no longer running$/);
  assert.equal(orphaned.state(), "abandoned", "a waiter retires nothing");
  assert.deepEqual(orphaned.run(orphaned.publish), orphaned.built);
  assert.equal(orphaned.state(), "released");

  // A lock that cannot be used costs coordination, never the build.
  const refused = open();
  assert.deepEqual(
    refused.run(refused.publish, (location) => location === refused.cache),
    refused.built,
  );
  assert.equal(fs.existsSync(refused.lockDir), false);
  const blocked = open();
  fs.writeFileSync(blocked.lockDir, "no directory");
  const unusable = DependencyBuildAdmission.wait(
    blocked.cache,
    blocked.marker,
    blocked.lockDir,
    1_000,
    undefined,
    () => assert.fail("nobody will free it"),
  );
  assert.ok(unusable.outcome === "unusable", unusable.outcome);
  assert.match(unusable.error.message, /^ttsx lock is no ordinary directory: /);
  assert.deepEqual(blocked.run(blocked.publish), blocked.built);
  assert.equal(fs.readFileSync(blocked.lockDir, "utf8"), "no directory");
  // The place can also stop qualifying meanwhile: nothing moves in it then.
  const allowing = (lock: string, times: number) => {
    let left = times;
    return (location: string): boolean =>
      location !== path.join(lock, "current") || left-- > 0;
  };
  const moved = open();
  const ended = AuthoredLock.abandon(moved.lock);
  assert.deepEqual(
    moved.run(moved.publish, allowing(moved.lockDir, 2)),
    moved.built,
  );
  assert.equal(
    moved.lock.reclaim(ended),
    "retired",
    "an ended holder's lock stayed",
  );
  const left = open();
  let generation: string | undefined;
  let stops = 0;
  assert.deepEqual(
    left.run(
      () => {
        generation = AuthoredLock.holder(left.lock);
        assert.ok(generation);
        LockHolder.sustain(left.lockDir, generation, () => () => ++stops);
        return left.publish();
      },
      allowing(left.lockDir, 1),
    ),
    left.built,
  );
  assert.ok(generation);
  try {
    assert.equal(stops, 1, "a refused dependency release must stop renewal");
    assert.equal(
      LockRecord.generation(path.join(left.lockDir, "current")),
      generation,
    );
    assert.ok(fs.existsSync(path.join(left.lockDir, `holder-${generation}`)));
  } finally {
    assert.equal(left.lock.release({ generation }), true);
  }
}
