import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { LockHolder } from "../../../../../packages/ttsc/src/internal/LockHolder";
import { LockRecord } from "../../../../../packages/ttsc/src/internal/LockRecord";
import { DependencyBuildAdmission } from "../../../../../packages/ttsc/src/launcher/internal/runtime/DependencyBuildAdmission";
import { acquireDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/acquireDependencyBuildLock";
import { inspectDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/inspectDependencyBuildLock";
import { reclaimDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/reclaimDependencyBuildLock";
import { releaseDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/releaseDependencyBuildLock";
import { ProcessIdentity } from "../../../../../packages/ttsc/src/system/process/ProcessIdentity";
import { TestProject } from "../../../../utils/src/TestProject";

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
 *    used. The build still runs and its renewal ends without moving a refused
 *    lock.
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
  const lease = acquireDependencyBuildLock(lockDir);
  assert.notEqual(lease, null);
  const held = inspectDependencyBuildLock(lockDir, Date.now());
  assert.equal(held.state, "active");
  let builds = 0;
  try {
    assert.throws(
      () => DependencyBuildAdmission.wait(cacheDir, metaPath, lockDir, 1),
      /dependency build admission timed out.*holding generation was not retired/,
    );
    assert.deepEqual(inspectDependencyBuildLock(lockDir, Date.now()), held);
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
    assert.deepEqual(inspectDependencyBuildLock(lockDir, Date.now()), held);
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
    assert.deepEqual(inspectDependencyBuildLock(lockDir, Date.now()), held);
  } finally {
    assert.equal(releaseDependencyBuildLock(lockDir, lease!), true);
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
    const lock = path.join(directory, "lock");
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
        lock,
        build,
        1_000,
        canChange,
      );
    const state = () => inspectDependencyBuildLock(lock, Date.now()).state;
    /** Calls `act` once, between the read of the cache and that of the lock. */
    const between = (act: () => void) => {
      let acted = false;
      return (location: string): boolean => {
        if (!acted && location === path.join(lock, "current")) {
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
  assert.equal(fs.existsSync(ready.lock), false, "a hit takes no lock");

  const raced = open();
  assert.deepEqual(
    raced.run(unneeded, raced.between(raced.publish)),
    raced.built,
    "published just before the lock was taken",
  );
  assert.equal(raced.state(), "released");

  const awaited = open();
  const peer = acquireDependencyBuildLock(awaited.lock)!;
  let pauses = 0;
  assert.deepEqual(
    DependencyBuildAdmission.wait(
      awaited.cache,
      awaited.marker,
      awaited.lock,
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
  assert.equal(releaseDependencyBuildLock(awaited.lock, peer), true);

  const finished = open();
  const last = acquireDependencyBuildLock(finished.lock)!;
  assert.deepEqual(
    DependencyBuildAdmission.wait(
      finished.cache,
      finished.marker,
      finished.lock,
      1_000,
      finished.between(() => {
        finished.publish();
        releaseDependencyBuildLock(finished.lock, last);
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
      const own = inspectDependencyBuildLock(fresh.lock, Date.now());
      assert.ok(own.state === "active", own.state);
      // This starts a thread only for a lock that no thread renews yet.
      LockHolder.sustain(fresh.lock, own.fence.generation, () => {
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
        const own = inspectDependencyBuildLock(doubled.lock, Date.now());
        assert.ok(own.state === "active", own.state);
        assert.equal(reclaimDependencyBuildLock(doubled.lock, own.fence), true);
        if (nested) assert.deepEqual(doubled.run(second.publish), second.built);
        else successors.push(acquireDependencyBuildLock(doubled.lock)!);
        return doubled.publish();
      }),
      doubled.built,
    );
    for (const successor of successors) {
      const held = inspectDependencyBuildLock(doubled.lock, Date.now());
      assert.deepEqual(
        held.state === "active" ? held.fence : held,
        successor,
        "a builder frees no lock but its own",
      );
      second.publish();
      assert.equal(releaseDependencyBuildLock(doubled.lock, successor), true);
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
  const lost = "f".repeat(32);
  const abandon = (lock: string): string => {
    const current = path.join(lock, "current");
    fs.mkdirSync(current, { recursive: true });
    fs.writeFileSync(path.join(current, "generation"), `${lost}\n`);
    fs.writeFileSync(
      path.join(current, "owner.json"),
      JSON.stringify({
        ...ProcessIdentity.of(),
        generation: lost,
        pid: 2_147_483_646,
      }),
    );
    return current;
  };
  const orphaned = open();
  abandon(orphaned.lock);
  const observed = DependencyBuildAdmission.wait(
    orphaned.cache,
    orphaned.marker,
    orphaned.lock,
    1_000,
  );
  assert.ok(observed.outcome === "abandoned", observed.outcome);
  assert.deepEqual(observed.fence, { generation: lost });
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
  assert.equal(fs.existsSync(refused.lock), false);
  const blocked = open();
  fs.writeFileSync(blocked.lock, "no directory");
  assert.deepEqual(blocked.run(blocked.publish), blocked.built);
  assert.equal(fs.readFileSync(blocked.lock, "utf8"), "no directory");
  // The place can also stop qualifying meanwhile: nothing moves in it then.
  const allowing = (lock: string, times: number) => {
    let left = times;
    return (location: string): boolean =>
      location !== path.join(lock, "current") || left-- > 0;
  };
  const moved = open();
  const current = abandon(moved.lock);
  assert.deepEqual(
    moved.run(moved.publish, allowing(moved.lock, 2)),
    moved.built,
  );
  assert.ok(fs.existsSync(current), "an ended holder's lock stays");
  const left = open();
  let generation: string | undefined;
  let stops = 0;
  assert.deepEqual(
    left.run(
      () => {
        const own = inspectDependencyBuildLock(left.lock, Date.now());
        assert.ok(own.state === "active");
        generation = own.fence.generation;
        LockHolder.sustain(left.lock, generation, () => () => ++stops);
        return left.publish();
      },
      allowing(left.lock, 1),
    ),
    left.built,
  );
  assert.ok(generation);
  try {
    assert.equal(stops, 1, "a refused dependency release must stop renewal");
    assert.equal(
      LockRecord.generation(path.join(left.lock, "current")),
      generation,
    );
    assert.ok(fs.existsSync(path.join(left.lock, `holder-${generation}`)));
  } finally {
    assert.equal(releaseDependencyBuildLock(left.lock, { generation }), true);
  }
}
