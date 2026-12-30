import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { createTtscPluginOptions } from "../../../../../packages/unplugin/src/core/createTtscPluginOptions";
import { createEsbuildBuildLifecycle } from "../../../../../packages/unplugin/src/core/esbuild/createEsbuildBuildLifecycle";
import { resolveOptions } from "../../../../../packages/unplugin/src/core/options/resolveOptions";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { beginTtscTransformBuild } from "../../../../../packages/unplugin/src/core/transform/cache/beginTtscTransformBuild";
import { createBuildSessionLease } from "../../../../../packages/unplugin/src/core/transform/cache/createBuildSessionLease";
import { createTransformCacheLease } from "../../../../../packages/unplugin/src/core/transform/cache/createTransformCacheLease";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { sharedBuildTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/sharedBuildTransformCache";
import { unplugin } from "../../../../../packages/unplugin/src/core/unplugin";
import type { ViteServeInputWatch } from "../../../../../packages/unplugin/src/core/vite/ViteServeInputWatch";
import { createViteBuildLifecycle } from "../../../../../packages/unplugin/src/core/vite/createViteBuildLifecycle";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createCachedDeliveryUnitFixture } from "../../internal/transform-project-cache/createCachedDeliveryUnitFixture";
import { observeValidationUnitGeneration } from "../../internal/transform-project-cache/observeValidationUnitGeneration";

/**
 * Verifies compiler callbacks and the shared session lease preserve ownership.
 *
 * The scripted timer runs the actual idle callback without sleeping or claiming
 * a native scheduling deadline. Lease entries are unresolved consumer promises,
 * not compiler results. The Vite controller also receives an existing supported
 * ready consumer fixture, without proving acquisition or installed Vite hooks.
 * Esbuild ownership uses its own actual controller and joined ready deliveries,
 * whose public observed epoch distinguishes repeated starts from owner counts.
 * Actual webpack/Rspack compilation stays in E2E.
 *
 * 1. Keep one promise through overlapping owners and repeated delivery passes.
 * 2. Release the final owner, cancel that grace through reacquisition, and then
 *    execute the final idle callback to require eviction.
 * 3. Register actual raw webpack/Rspack hooks against captured compiler inputs;
 *    equal options share a pair, closing both watch sessions preserves it, one
 *    compiler shutdown preserves it and the last drops it.
 * 4. Run the phases of Rollup and Rolldown, the servers and builds of Vite, and
 *    the starts and disposals of esbuild, and require each to hold its cache
 *    until its own session ends.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls createEsbuildBuildLifecycle, createViteBuildLifecycle, createTransformCacheLease, beginTtscTransformBuild, sharedBuildTransformCache and actual raw webpack/Rspack registration, watchClose and shutdown callbacks; exact promise and pair identity after both session closures and controlled idle distinguish premature compiler-lease reclamation and stale registry retention.
 * @evidence contracts/testing.md#independent-expectations Active owners and ordinary pass boundaries retain the same promise; final idle removes it. Literal tap names, one restoration rule, 2000ms requested grace and callback cancellation specify independent ownership expectations, not compile counts.
 * @evidence contracts/testing.md#distinguishing-cases Two overlapping owners, duplicate idle release, reacquisition before grace, final idle, equal and distinct option keys, both compiler hook families and a later fresh pair are contrasted. Both compiler sessions close before either compiler shuts down; running idle must preserve their shared promise and pair until actual shutdown releases the final compiler. The actual Vite controller contrasts duplicate/unstarted owners, replacement-before-end, final serve reset, ordinary grace reacquisition, non-nullish watch values, close and late end. Esbuild distinguishes unstarted, duplicate, unknown, overlapping and late disposal identities; two actual coordinator deliveries observe different pass epochs after repeated starts while retaining the exact Promise. The last esbuild disposal starts the grace, which another plugin of equal options cancels. A Rollup session contrasts repeated watching phases, overlapping one-shot builds and unmatched ends. No compiler output production or installed-host equivalence is inferred.
 * @evidence contracts/testing.md#execution-ownership This exported source unit calls real owners in process. The leases take scripted timers as a parameter, and the two ready coordinator deliveries are joined; no global is replaced and no Go peer, host, artifact or wall-clock wait is used.
 */
export async function test_build_cache_leases_follow_compiler_and_session_ownership(): Promise<void> {
  const ledger = new TestFailureLedger();
  for (const framework of ["rollup", "rolldown"] as const)
    await ledger.rowAsync(framework, () => assertPhases(framework));
  await assertOwners(ledger);
  ledger.throwIfFailed("a cache lease did not follow its owner");
}

/**
 * A one-shot Rollup build ends with its phase, a watching one only where its
 * watcher closes.
 */
async function assertPhases(framework: "rollup" | "rolldown"): Promise<void> {
  const { runIdle, scheduled, timers } = scriptTimers();
  const options = { project: `ownership-only-${framework}.tsconfig.json` };
  const pending = new Promise<TtscCachedProjectTransform>(() => {});
  // The first request creates the pair, so the plugin gets this one.
  const held = sharedBuildTransformCache(
    JSON.stringify(resolveOptions(options)),
    undefined,
    timers,
  );
  held.cache.set("consumer", pending);
  try {
    const raw = createTtscPluginOptions(options, { framework } as never, {
      createCache: () => assert.fail("the pair is open already"),
      createServeInputs: () => ({}) as ViteServeInputWatch,
      cwd: () => process.cwd(),
      environment: {},
      farmFallback: () => undefined,
      openBridge: () => ({
        begin: () => 1,
        changed: () => undefined,
        close: async () => undefined,
        compiled: () => undefined,
        owes: () => false,
        register: () => undefined,
      }),
    });
    const block = raw[framework] as Record<string, unknown>;
    for (const watchMode of [false, true]) {
      const call = (hook: unknown): unknown =>
        (hook as (this: unknown) => unknown).call({
          meta: { rollupVersion: "4.0.0", watchMode },
        });
      const phase = `watchMode ${watchMode}`;
      await call(raw.buildStart);
      assert.equal(scheduled.size, 0, `${phase}: a build holds the pair`);
      await call(block.buildEnd);
      assert.equal(scheduled.size, watchMode ? 0 : 1, phase);
      if (watchMode) await call(block.closeWatcher);
      assert.equal(scheduled.size, 1, `${phase}: the session ended`);
      assert.equal(held.cache.get("consumer"), pending);
    }
    runIdle();
    assert.equal(held.cache.size, 0);
  } finally {
    runIdle();
  }
}

/** Timers whose callbacks run when the case says so. */
function scriptTimers() {
  const scheduled = new Map<object, () => void>();
  const delays: number[] = [];
  const count = { unrefs: 0 };
  const runIdle = (): void => {
    for (const [handle, callback] of [...scheduled]) {
      scheduled.delete(handle);
      callback();
    }
  };
  const timers = {
    setTimeout: (callback: () => void, delay: number) => {
      const handle = {
        unref: () => {
          count.unrefs += 1;
        },
      } as unknown as NodeJS.Timeout;
      delays.push(delay);
      scheduled.set(handle, callback);
      return handle;
    },
    clearTimeout: (handle: NodeJS.Timeout) => void scheduled.delete(handle),
  };
  const leaseOf = (cache: ReturnType<typeof createTtscTransformCache>) =>
    createTransformCacheLease(cache, undefined, timers);
  return { count, delays, leaseOf, runIdle, scheduled, timers };
}

/** One row for each owner of a lease, over timers and caches of its own. */
async function assertOwners(ledger: TestFailureLedger): Promise<void> {
  const row = (
    name: string,
    body: (scripted: ReturnType<typeof scriptTimers>) => void | Promise<void>,
  ): Promise<void> =>
    ledger.rowAsync(name, async () => {
      const scripted = scriptTimers();
      try {
        await body(scripted);
      } finally {
        scripted.runIdle();
      }
      const { count, delays } = scripted;
      assert.ok(delays.length > 0);
      assert.ok(delays.every((delay) => delay === 2000));
      assert.equal(count.unrefs, delays.length);
    });
  const pending = new Promise<TtscCachedProjectTransform>(() => {});

  await row("one lease", ({ leaseOf, runIdle, scheduled }) => {
    const cache = createTtscTransformCache();
    cache.set("consumer", pending);
    const lease = leaseOf(cache);
    lease.acquire();
    lease.acquire();
    for (let pass = 0; pass < 3; pass += 1) {
      beginTtscTransformBuild(cache);
      assert.equal(cache.get("consumer"), pending);
    }
    lease.release();
    assert.equal(scheduled.size, 0);
    lease.release();
    lease.release();
    assert.equal(scheduled.size, 1, "duplicate release does not add a timer");
    assert.equal(cache.get("consumer"), pending);
    lease.acquire();
    assert.equal(scheduled.size, 0, "reacquisition cancels pending idle");
    runIdle();
    assert.equal(cache.get("consumer"), pending);
    lease.release();
    runIdle();
    assert.equal(cache.size, 0);
  });

  const shutdowns: (() => void)[] = [];
  await row("compilers of webpack and Rspack", (scripted) => {
    const { runIdle, scheduled, timers } = scripted;
    const options = { project: "ownership-only-never-compiled.tsconfig.json" };
    // The first request creates the pair, so both compilers get this one.
    const key = JSON.stringify(resolveOptions(options));
    const share = (name: string) =>
      sharedBuildTransformCache(name, undefined, timers);
    const shared = share(key);
    const plugins = (["webpack", "rspack"] as const).map((framework) => ({
      framework,
      plugin: unplugin.raw(options, {
        framework,
        [framework]: { compiler: {} },
      } as never),
    }));
    assert.equal(scheduled.size, 0, "a compiler holds the pair it finds");
    assert.equal(share(key), shared);
    assert.notEqual(share(key + "distinct"), shared);
    runIdle();
    shared.cache.set("consumer", pending);
    for (const { framework, plugin } of plugins) {
      const rules: unknown[] = [];
      const names: string[] = [];
      let watchClose: (() => void) | undefined;
      let shutdown: (() => void) | undefined;
      const compiler = {
        options: { module: { rules } },
        hooks: {
          done: {
            tap: (name: string) => {
              names.push(name);
            },
          },
          watchClose: {
            tap: (name: string, callback: () => void) => {
              names.push(name);
              watchClose = callback;
            },
          },
          shutdown: {
            tap: (name: string, callback: () => void) => {
              names.push(name);
              shutdown = callback;
            },
          },
        },
      };
      const register = plugin[framework];
      assert.equal(typeof register, "function");
      (register as (compiler: unknown) => void)(compiler);
      assert.deepEqual(names, [
        "ttsc-unplugin",
        "ttsc-unplugin",
        "ttsc-unplugin",
      ]);
      assert.equal(rules.length, 1);
      assert.equal(typeof watchClose, "function");
      assert.equal(typeof shutdown, "function");
      shutdowns.push(shutdown!);
      watchClose!();
      runIdle();
      assert.equal(
        shared.cache.get("consumer"),
        pending,
        "closing a watch session must retain its compiler's lease",
      );
      assert.equal(sharedBuildTransformCache(key), shared);
    }
    shutdowns[0]!();
    runIdle();
    assert.equal(shared.cache.get("consumer"), pending);
    assert.equal(sharedBuildTransformCache(key), shared);
    shutdowns[1]!();
    assert.equal(
      shared.cache.get("consumer"),
      pending,
      "last shutdown starts grace",
    );
    runIdle();
    assert.equal(shared.cache.size, 0);
    assert.notEqual(share(key), shared);
  });
  // A failed row must not leave its compilers open.
  for (const shutdown of shutdowns) shutdown();

  await row("the two caches of Vite", ({ leaseOf, runIdle, scheduled }) => {
    // A server and a watching build never touch what ordinary builds share.
    const own = createTtscTransformCache();
    const lent = createTtscTransformCache();
    own.set("consumer", pending);
    lent.set("consumer", pending);
    let opened = 0;
    const split = createViteBuildLifecycle(own, () => {
      opened += 1;
      return { cache: lent, lease: leaseOf(lent) };
    });
    const container = {};
    split.configure({ command: "serve" });
    split.start(container);
    assert.equal(split.cache, own);
    split.end(container);
    assert.equal(own.size, 0);
    split.configure({ command: "build", build: { watch: {} } });
    split.start(container);
    assert.equal(split.cache, own);
    split.close();
    assert.equal(opened, 0, "neither opens the shared cache");
    split.configure({ command: "build" });
    split.start(container);
    assert.equal(split.cache, lent);
    split.end(container);
    split.end(container);
    assert.equal(scheduled.size, 1, "one build holds and releases it once");
    assert.equal(lent.size, 1);
    runIdle();
    assert.equal(lent.size, 0);
    assert.equal(opened, 1);
  });

  await row("sessions of Vite", ({ leaseOf, runIdle, scheduled }) => {
    const fixture = createCachedDeliveryUnitFixture();
    const ready = Promise.resolve(fixture.good);
    const lifecycle = createViteBuildLifecycle(fixture.cache, () => ({
      cache: fixture.cache,
      lease: leaseOf(fixture.cache),
    }));
    const first = {};
    const replacement = {};
    const seed = (): void => {
      fixture.cache.set(fixture.key, ready);
    };
    try {
      assert.equal(lifecycle.command, undefined);
      assert.equal(lifecycle.watching, true);
      assert.equal(lifecycle.buildWatching, false);
      lifecycle.start(first);
      lifecycle.configure({
        command: "serve",
        server: { watch: null },
        build: { watch: undefined },
      });
      assert.equal(lifecycle.watching, false);
      assert.equal(lifecycle.buildWatching, false);
      seed();
      assert.equal(
        lifecycle.end(first),
        true,
        "an unconfigured start did not register an owner",
      );
      assert.equal(fixture.cache.size, 0);
      lifecycle.configure({
        command: "serve",
        server: { watch: undefined },
        build: { watch: null },
      });
      assert.equal(lifecycle.watching, true);
      assert.equal(lifecycle.buildWatching, false);
      seed();
      lifecycle.start(first);
      lifecycle.start(first);
      lifecycle.start(replacement);
      assert.equal(
        lifecycle.end({}),
        false,
        "an unstarted identity cannot decrement active owners",
      );
      assert.equal(
        lifecycle.end(first),
        false,
        "replacement starts before its predecessor ends",
      );
      assert.equal(fixture.cache.get(fixture.key), ready);
      assert.equal(
        lifecycle.end(replacement),
        true,
        "duplicate start did not add ownership",
      );
      assert.equal(
        fixture.cache.size,
        0,
        "last serve end resets the ready consumer owner",
      );

      const settled = {
        command: "serve",
        server: { watch: undefined as unknown },
        build: { watch: undefined as unknown },
      };
      lifecycle.configure(settled);
      settled.server.watch = null;
      lifecycle.start(first);
      assert.equal(
        lifecycle.watching,
        false,
        "later config hooks disable serve watching",
      );
      assert.equal(lifecycle.usePolling, false);
      lifecycle.end(first);
      settled.server.watch = { usePolling: true };
      lifecycle.start(first);
      assert.equal(
        lifecycle.watching,
        true,
        "the next container reads its current watch options",
      );
      assert.equal(lifecycle.usePolling, true);
      lifecycle.end(first);
      settled.server.watch = {};
      lifecycle.start(first);
      assert.equal(
        lifecycle.usePolling,
        false,
        "native watching withdraws the previous polling declaration",
      );
      lifecycle.end(first);
      settled.command = "build";
      lifecycle.configure(settled);
      settled.build.watch = {};
      seed();
      lifecycle.start(first);
      assert.equal(lifecycle.buildWatching, true);
      lifecycle.end(first);
      assert.equal(scheduled.size, 0, "late build watch retains the session");
      assert.equal(fixture.cache.get(fixture.key), ready);
      settled.build.watch = null;
      lifecycle.start(first);
      assert.equal(lifecycle.buildWatching, false);
      lifecycle.end(first);
      assert.equal(
        scheduled.size,
        1,
        "late watch removal releases ordinary build grace",
      );
      runIdle();
      assert.equal(fixture.cache.size, 0);

      lifecycle.configure({ command: "build" });
      seed();
      lifecycle.start(first);
      lifecycle.start(replacement);
      assert.equal(lifecycle.end(first), false);
      assert.equal(scheduled.size, 0);
      assert.equal(lifecycle.end(replacement), true);
      assert.equal(scheduled.size, 1);
      assert.equal(
        fixture.cache.get(fixture.key),
        ready,
        "ordinary build releases through grace",
      );
      lifecycle.start(first);
      assert.equal(
        scheduled.size,
        0,
        "a new ordinary build cancels the idle release",
      );
      runIdle();
      assert.equal(fixture.cache.get(fixture.key), ready);
      assert.equal(lifecycle.end(first), true);
      runIdle();
      assert.equal(fixture.cache.size, 0);

      lifecycle.configure({ command: "build", build: { watch: false } });
      assert.equal(
        lifecycle.buildWatching,
        true,
        "any non-nullish build watch value enables watch mode",
      );
      seed();
      lifecycle.start(first);
      assert.equal(lifecycle.end(first), true);
      assert.equal(scheduled.size, 0);
      assert.equal(fixture.cache.get(fixture.key), ready);
      lifecycle.start(replacement);
      lifecycle.close();
      assert.equal(fixture.cache.size, 0);
      assert.equal(
        lifecycle.end(replacement),
        true,
        "late end after close cannot decrement below zero",
      );
      seed();
      lifecycle.start(first);
      assert.equal(lifecycle.end(first), true);
      assert.equal(
        fixture.cache.get(fixture.key),
        ready,
        "a fresh watch owner still uses the reset identity set",
      );
    } finally {
      lifecycle.close();
      fixture.dispose();
    }
  });

  await row("contexts of esbuild", async ({ leaseOf, runIdle, scheduled }) => {
    const fixture = createCachedDeliveryUnitFixture();
    const first = {};
    const replacement = {};
    try {
      const projectRoot = path.dirname(path.dirname(fixture.file));
      const tsconfig = path.join(projectRoot, "tsconfig.json");
      const observed = observeValidationUnitGeneration(projectRoot, {
        ...fixture.good.result,
        hostInputs: [tsconfig],
        hostInputHashes: {
          [tsconfig]: createHash("sha256")
            .update(fs.readFileSync(tsconfig))
            .digest("hex"),
        },
        hostInputRealpaths: { [tsconfig]: fs.realpathSync.native(tsconfig) },
      });
      const esbuildOwner = Promise.resolve(observed);
      // Another plugin with equal options holds the pair first.
      const esbuildLease = leaseOf(fixture.cache);
      const pair = { cache: fixture.cache, lease: esbuildLease };
      const sibling = createEsbuildBuildLifecycle(pair);
      const esbuildLifecycle = createEsbuildBuildLifecycle(pair);
      fixture.cache.set(fixture.key, esbuildOwner);
      sibling.start(replacement);
      esbuildLifecycle.dispose(first);
      esbuildLifecycle.dispose(replacement);
      assert.equal(
        scheduled.size,
        0,
        "setup without start cannot release another owner",
      );
      esbuildLifecycle.start(first);
      assert.equal(
        (
          await fixture.api.transformTtsc(
            fixture.file,
            fixture.source,
            fixture.options,
            undefined,
            fixture.cache,
          )
        )?.code,
        fixture.code,
      );
      const firstEpoch = observed.deliveryEpoch;
      assert.equal(typeof firstEpoch, "number");
      esbuildLifecycle.start(first);
      assert.equal(
        (
          await fixture.api.transformTtsc(
            fixture.file,
            fixture.source,
            fixture.options,
            undefined,
            fixture.cache,
          )
        )?.code,
        fixture.code,
      );
      assert.notEqual(
        observed.deliveryEpoch,
        firstEpoch,
        "even a duplicate owner's start opens another actual delivery pass",
      );
      assert.equal(fixture.cache.get(fixture.key), esbuildOwner);
      sibling.dispose(replacement);
      esbuildLifecycle.start(replacement);
      esbuildLifecycle.dispose({});
      esbuildLifecycle.dispose(first);
      esbuildLifecycle.dispose(first);
      assert.equal(
        scheduled.size,
        0,
        "the replacement still holds the lease, however often the old one ends",
      );
      esbuildLifecycle.dispose(replacement);
      assert.equal(scheduled.size, 1, "a duplicate start added no hold");
      assert.equal(
        fixture.cache.get(fixture.key),
        esbuildOwner,
        "the next build of the script finds the generation",
      );
      sibling.start(first);
      runIdle();
      assert.equal(fixture.cache.get(fixture.key), esbuildOwner);
      sibling.dispose(first);
      runIdle();
      assert.equal(fixture.cache.size, 0);
    } finally {
      fixture.dispose();
    }
  });

  // Phases repeat only while the session watches.
  ledger.row("a build session of Rollup", () => {
    const holds = { acquired: 0, released: 0 };
    const session = createBuildSessionLease({
      acquire: () => void (holds.acquired += 1),
      release: () => void (holds.released += 1),
    });
    session.end();
    session.close();
    assert.deepEqual(holds, { acquired: 0, released: 0 });
    session.begin(true);
    session.begin(true);
    session.begin(false);
    session.begin(false);
    assert.deepEqual(holds, { acquired: 3, released: 0 });
    session.end();
    session.end();
    session.end();
    assert.deepEqual(holds, { acquired: 3, released: 2 });
    session.close();
    session.close();
    assert.deepEqual(holds, { acquired: 3, released: 3 });
    session.begin(true);
    assert.equal(holds.acquired, 4, "a later session holds it again");
  });
}
