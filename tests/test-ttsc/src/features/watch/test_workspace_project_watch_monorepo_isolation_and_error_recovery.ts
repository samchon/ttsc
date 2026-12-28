import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { ResidentCheckWatchChange } from "../../../../../packages/ttsc/src/compiler/internal/build/ResidentCheckWatchChange";
import type { RunBuildOptions } from "../../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import { readProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import type { WatchTopologyWorkerProtocol } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopologyWorkerProtocol";
import { WorkspaceProjectWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/WorkspaceProjectWatch";
import { ProjectPluginEntries } from "../../../../../packages/ttsc/src/plugin/internal/load/ProjectPluginEntries";
import type { ITtscProjectInputSnapshot } from "../../../../../packages/ttsc/src/structures/internal/ITtscProjectInputSnapshot";
import type { TtscBuildResult } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildResult";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies multi-package monorepo rule isolation across independent
 * `packages/<pkg>/{lint.config.ts,package.json,tsconfig.json}` packages and
 * error/registration-failure recovery in `WorkspaceProjectWatch`.
 *
 * In a monorepo where each package owns its own `tsconfig.json`, `package.json`
 * and `lint.config.ts`, delegated workspace watches must keep each package's
 * options, plugins, session and config reloads completely isolated, and must
 * never replay stale passing results after a thrown check or send empty deltas
 * to a resident session whose watcher failed to register.
 *
 * 1. Create a monorepo with `packages/pkg-a`, `packages/pkg-b` and
 *    `packages/pkg-c`, each with distinct `tsconfig.json`, `package.json` and
 *    `lint.config.ts`, and verify `ProjectPluginEntries.resolvePluginEntries`
 *    resolves strictly per-package plugins with zero cross-package leakage.
 * 2. Run `WorkspaceProjectWatch.checksAsync()` delegating `pkg-b` and `pkg-c` from
 *    `pkg-a`, verifying each package receives its own `cwd` and `tsconfig` with
 *    no consumer `plugins`, `pluginConfigDir` or `passthrough` leaked, and that
 *    `pkg-b` registers its watch before its single check.
 * 3. Emit a `lint.config.ts` config change on `pkg-b` and verify only `pkg-b`'s
 *    session reloads (`{ reload: true }`). `pkg-c`, whose watch refused once,
 *    is checked again but not reloaded.
 * 4. Verify thrown check recovery (sync and async) keeps the unit dirty and
 *    reloads instead of replaying a stale passing result, and that settle hands
 *    a thrown sync check's watch the failed report; verify refused initial
 *    topology registration queues `{ reload: true }` instead of `{}`; verify
 *    the `verify()` that follows a synchronous first check refreshes
 *    `programFiles` both when membership grows quietly and when
 *    `status`/`stdout` also change (without firing `onChange` if `close()`
 *    lands during the topology refresh); verify sync-check to async-check
 *    handoff queues `{ reload: true }` so a stale resident session is never
 *    reused; verify concurrent `close()` mid-`checksAsync` and mid-`settle`
 *    spawns no session or topology after close, closes the one already
 *    registered, and appends zero shutdown stderr for remaining siblings.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises production `ProjectPluginEntries.resolvePluginEntries` on real temporary monorepo manifests and drives production `WorkspaceProjectWatch.checksAsync`, `checks`, `settle` and `close` with recording sessions and topologies.
 * @evidence contracts/testing.md#independent-expectations Authored per-package plugin specifiers, option isolation invariants, exact `{ reload: true }` payloads, error statuses, refreshed `programFiles` lists and zero post-close resource counts come directly from the monorepo isolation and watch contracts.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts independent package plugin discovery, registration before an asynchronous first check, isolated `lint.config.ts` config reload on one sibling, thrown check recovery versus stale replay, refused topology registration reload queuing, silent `programFiles` growth and simultaneous result+`programFiles` updates during `verify()` after a synchronous first check (including mid-refresh `close()`), sync-to-async resident reload handoff, and concurrent `close()` races mid-`checksAsync` and mid-`settle`. `test_workspace_project_watch_registers_a_resident_project_before_its_first_check` owns the asynchronous registration order in depth.
 * @evidence contracts/testing.md#execution-ownership The test-ttsc unit runner calls this named export with a `TestProject` temporary monorepo and no real compiler subprocess or worker thread.
 */
export async function test_workspace_project_watch_monorepo_isolation_and_error_recovery(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-monorepo-isolation-"),
  );
  fs.writeFileSync(
    path.join(root, "pnpm-workspace.yaml"),
    'packages:\n  - "packages/*"\n',
    "utf8",
  );

  const makePackage = (
    name: string,
    pluginTransform?: string,
    lintConfigContent?: string,
  ) => {
    const dir = path.join(root, "packages", name);
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    const tsconfig = path.join(dir, "tsconfig.json");
    const packageJson = path.join(dir, "package.json");
    const lintConfig = path.join(dir, "lint.config.ts");
    const indexTs = path.join(dir, "src", "index.ts");
    fs.writeFileSync(
      packageJson,
      JSON.stringify({ name: `@mono/${name}`, private: true }, null, 2),
      "utf8",
    );
    fs.writeFileSync(
      tsconfig,
      JSON.stringify(
        {
          compilerOptions: {
            strict: true,
            ...(pluginTransform === undefined
              ? {}
              : { plugins: [{ transform: pluginTransform }] }),
          },
          include: ["src/**/*.ts"],
        },
        null,
        2,
      ),
      "utf8",
    );
    if (lintConfigContent !== undefined) {
      fs.writeFileSync(lintConfig, lintConfigContent, "utf8");
    }
    fs.writeFileSync(indexTs, `export const ${name.replace("-", "_")} = 1;\n`);
    return { dir, tsconfig, packageJson, lintConfig, indexTs };
  };

  const pkgA = makePackage(
    "pkg-a",
    "./plugin-a.cjs",
    'export default { rules: { "rule-a": "error" } };\n',
  );
  const pkgB = makePackage(
    "pkg-b",
    "./plugin-b.cjs",
    'export default { rules: { "rule-b": "warn" } };\n',
  );
  const pkgC = makePackage("pkg-c");

  // 1. Per-package plugin discovery stays strictly isolated by package root.
  const entriesA = ProjectPluginEntries.resolvePluginEntries(
    readProjectConfig({ cwd: pkgA.dir, tsconfig: pkgA.tsconfig }),
  );
  const entriesB = ProjectPluginEntries.resolvePluginEntries(
    readProjectConfig({ cwd: pkgB.dir, tsconfig: pkgB.tsconfig }),
  );
  const entriesC = ProjectPluginEntries.resolvePluginEntries(
    readProjectConfig({ cwd: pkgC.dir, tsconfig: pkgC.tsconfig }),
  );
  assert.deepEqual(entriesA, [
    { baseDir: pkgA.dir, config: { transform: "./plugin-a.cjs" } },
  ]);
  assert.deepEqual(entriesB, [
    { baseDir: pkgB.dir, config: { transform: "./plugin-b.cjs" } },
  ]);
  assert.deepEqual(entriesC, []);

  // 2. WorkspaceProjectWatch isolates options, sessions and lint.config.ts reloads per package.
  const sessionsByConfig = new Map<string, MonorepoRecordingSession>();
  const topologiesByConfig = new Map<string, MonorepoRecordingTopology>();
  const errors: string[] = [];
  let changeCount = 0;

  let throwOnB = false;
  let refuseFirstRefreshOnC = true;

  const watch = new WorkspaceProjectWatch(
    { singleThreaded: true },
    {
      onChange: () => {
        ++changeCount;
      },
      onError: (location, error) => {
        errors.push(`${location}: ${(error as Error).message}`);
      },
      onFailure: (error) => {
        throw new Error("unexpected failure", { cause: error });
      },
    },
    {
      check: () => {
        throw new Error("sync check unused in checksAsync test");
      },
      checkAsync: async () => {
        throw new Error("one-shot checkAsync unused when createSession is set");
      },
      createSession: () => {
        const session = new MonorepoRecordingSession((config, options) => {
          sessionsByConfig.set(config, session);
          // Strict per-package isolation: never leak consumer options into siblings.
          assert.equal(options.cwd, path.dirname(config));
          assert.equal(options.tsconfig, config);
          assert.equal(options.emit, false);
          assert.equal(options.plugins, undefined);
          assert.equal(options.pluginConfigDir, undefined);
          assert.equal(options.passthrough, undefined);
          if (config === pkgB.tsconfig && throwOnB) {
            throw new Error("pkg-b broken tsconfig");
          }
          return {
            diagnostics: [],
            programFiles: [path.join(path.dirname(config), "src", "index.ts")],
            status: 0,
            stderr: "",
            stdout: `${path.basename(path.dirname(config))} ok\n`,
          };
        });
        return session;
      },
      createTopology: (options, callbacks) => {
        const refuse =
          options.tsconfig === pkgC.tsconfig && refuseFirstRefreshOnC;
        if (refuse) refuseFirstRefreshOnC = false;
        const topology = new MonorepoRecordingTopology(callbacks, refuse);
        topologiesByConfig.set(options.tsconfig!, topology);
        return topology;
      },
    },
  );

  const addedInB = path.join(pkgB.dir, "src", "added.ts");

  const cycle = (): Promise<TtscBuildResult> =>
    watch.checksAsync()(pkgA.tsconfig, [pkgB.tsconfig, pkgC.tsconfig]);

  // Initial cycle: both pkg-b and pkg-c run in their own isolated sessions.
  const first = await cycle();
  assert.equal(first.status, 0);
  assert.equal(
    first.stdout,
    `ttsc: ${pkgB.tsconfig}\npkg-b ok\nttsc: ${pkgC.tsconfig}\npkg-c ok\n`,
  );
  assert.notEqual(
    sessionsByConfig.get(pkgB.tsconfig),
    sessionsByConfig.get(pkgC.tsconfig),
    "each delegated package must own a distinct resident session",
  );

  // pkg-b registered before its check and takes the check's programFiles
  // at settle; pkg-c refused its registration and queues a reload.
  assert.equal(errors.length, 1);
  assert.ok(errors[0]!.includes(pkgC.tsconfig));
  assert.deepEqual(topologiesByConfig.get(pkgB.tsconfig)!.refreshes, [
    {
      mode: "reportFollows",
      notify: false,
      programFiles: undefined,
      revision: undefined,
    },
  ]);
  await watch.settle();
  assert.deepEqual(topologiesByConfig.get(pkgB.tsconfig)!.refreshes, [
    {
      mode: "reportFollows",
      notify: false,
      programFiles: undefined,
      revision: undefined,
    },
    { notify: true, programFiles: [pkgB.indexTs], revision: 0 },
  ]);
  assert.deepEqual(
    sessionsByConfig.get(pkgB.tsconfig)!.changes,
    [{}],
    "a watch registered before the first check leaves nothing to verify",
  );

  // Next cycle: pkg-b replays untouched; pkg-c (which failed registration) MUST receive { reload: true }!
  const second = await cycle();
  assert.equal(second.status, 0);
  assert.equal(
    sessionsByConfig.get(pkgB.tsconfig)!.changes.length,
    1,
    "unchanged pkg-b must replay without running its session",
  );
  assert.deepEqual(
    sessionsByConfig.get(pkgC.tsconfig)!.changes,
    [{ invalidate: true }, { reload: true }],
    "unwatched pkg-c after refused registration must reload instead of sending empty delta {}",
  );
  await watch.settle();

  // 3. Editing packages/pkg-b/lint.config.ts reloads ONLY pkg-b, never pkg-c.
  // The watch of pkg-c refused once and may have missed a change, so its stored
  // result does not stand (samchon/ttsc#2991).
  const cRunsBefore = sessionsByConfig.get(pkgC.tsconfig)!.changes.length;
  topologiesByConfig.get(pkgB.tsconfig)!.callbacks.onInputChange({
    kind: "config",
    path: pkgB.lintConfig,
  });
  assert.ok(changeCount >= 1);
  const third = await cycle();
  assert.equal(third.status, 0);
  assert.deepEqual(sessionsByConfig.get(pkgB.tsconfig)!.changes.at(-1), {
    reload: true,
  });
  assert.deepEqual(
    sessionsByConfig.get(pkgC.tsconfig)!.changes.slice(cRunsBefore),
    [{ invalidate: true }],
    "pkg-b lint.config.ts edit must not reload pkg-c",
  );
  await watch.settle();

  // 4. Thrown check on pkg-b must NOT leave stale passing result clean on the next cycle.
  throwOnB = true;
  topologiesByConfig.get(pkgB.tsconfig)!.callbacks.onInputChange({
    kind: "compiler",
    path: pkgB.indexTs,
  });
  const broken = await cycle();
  assert.equal(broken.status, 2);
  assert.ok(broken.stderr.includes("pkg-b broken tsconfig"));

  // Next cycle WITHOUT any new watcher event: pkg-b must still re-run (with reload: true), NOT replay old ok!
  const stillBroken = await cycle();
  assert.equal(stillBroken.status, 2);
  assert.ok(stillBroken.stderr.includes("pkg-b broken tsconfig"));
  assert.deepEqual(sessionsByConfig.get(pkgB.tsconfig)!.changes.at(-1), {
    reload: true,
  });

  // Fixing pkg-b recovers cleanly on the next cycle.
  throwOnB = false;
  const recovered = await cycle();
  assert.equal(recovered.status, 0);
  assert.ok(recovered.stdout.includes("pkg-b ok"));
  assert.deepEqual(sessionsByConfig.get(pkgB.tsconfig)!.changes.at(-1), {
    reload: true,
  });

  await watch.close();

  // Also verify sync checks() does not replay stale passing result after a throw,
  // and queues reload: true for any existing resident session on sync->async handoff.
  let syncThrow = false;
  const syncTopologies = new Map<string, MonorepoRecordingTopology>();
  const syncSessions = new Map<string, MonorepoRecordingSession>();
  const syncWatch = new WorkspaceProjectWatch(
    {},
    {
      onChange: () => {},
      onError: () => {},
      onFailure: (error) => {
        throw new Error("unexpected sync failure", { cause: error });
      },
    },
    {
      check: (options) => {
        if (syncThrow) throw new Error("sync pkg-b boom");
        return {
          diagnostics: [],
          status: 0,
          stderr: "",
          stdout: `${path.basename(path.dirname(options.tsconfig!))} sync ok\n`,
        };
      },
      checkAsync: async () => {
        throw new Error("one-shot checkAsync unused when createSession is set");
      },
      createSession: () => {
        const session = new MonorepoRecordingSession((config) => {
          syncSessions.set(config, session);
          return {
            diagnostics: [],
            programFiles: [path.join(path.dirname(config), "src", "index.ts")],
            status: 0,
            stderr: "",
            stdout: `${path.basename(path.dirname(config))} async ok\n`,
          };
        });
        return session;
      },
      createTopology: (options, callbacks) => {
        const topology = new MonorepoRecordingTopology(callbacks, false);
        syncTopologies.set(options.tsconfig!, topology);
        return topology;
      },
    },
  );
  // Seed a resident session via checksAsync(), then run sync checks() (pass & throw).
  assert.equal(
    (await syncWatch.checksAsync()(pkgA.tsconfig, [pkgB.tsconfig])).status,
    0,
  );
  await syncWatch.settle();
  // Successful sync check after a compiler edit bypasses unit.session, so the
  // next async check must receive { reload: true } rather than only a delta.
  syncTopologies.get(pkgB.tsconfig)!.callbacks.onInputChange({
    kind: "compiler",
    path: pkgB.indexTs,
  });
  assert.equal(syncWatch.checks()(pkgA.tsconfig, [pkgB.tsconfig]).status, 0);
  syncTopologies.get(pkgB.tsconfig)!.callbacks.onInputChange({
    kind: "compiler",
    path: pkgB.indexTs,
  });
  assert.equal(
    (await syncWatch.checksAsync()(pkgA.tsconfig, [pkgB.tsconfig])).status,
    0,
  );
  assert.deepEqual(
    syncSessions.get(pkgB.tsconfig)!.changes.at(-1),
    { reload: true },
    "sync check bypassing an existing resident session must force reload on next async check",
  );
  // Sync throw keeps unit dirty AND queues reload: true for a subsequent async check.
  syncThrow = true;
  syncTopologies.get(pkgB.tsconfig)!.callbacks.onInputChange({
    kind: "compiler",
    path: pkgB.indexTs,
  });
  assert.equal(syncWatch.checks()(pkgA.tsconfig, [pkgB.tsconfig]).status, 2);
  // The thrown check reported no Program, so settle hands its watch the
  // failure, which lists only while a registration waits for a report.
  await syncWatch.settle();
  assert.deepEqual(syncTopologies.get(pkgB.tsconfig)!.refreshes.at(-1), {
    mode: "reportFailed",
    notify: true,
    programFiles: undefined,
    revision: 0,
  });
  assert.equal(
    syncWatch.checks()(pkgA.tsconfig, [pkgB.tsconfig]).status,
    2,
    "sync check must remain dirty after a throw rather than replaying stale passing result",
  );
  assert.equal(
    (await syncWatch.checksAsync()(pkgA.tsconfig, [pkgB.tsconfig])).status,
    0,
  );
  assert.deepEqual(
    syncSessions.get(pkgB.tsconfig)!.changes.at(-1),
    { reload: true },
    "thrown sync check must queue reload: true before async recovery",
  );
  await syncWatch.close();

  // Concurrent close() mid-checksAsync and mid-settle must spawn ZERO post-close
  // sessions or topologies and emit zero spurious shutdown stderr for queued siblings.
  for (const rejectInFlight of [false, true]) {
    let createdSessions = 0;
    let createdTopologies = 0;
    let syncCalls = 0;
    let releaseB!: () => void;
    let failB!: (error: Error) => void;
    let bStarted!: () => void;
    const bStartedPromise = new Promise<void>((resolve) => {
      bStarted = resolve;
    });
    const bGate = new Promise<void>((resolve, reject) => {
      releaseB = resolve;
      failB = reject;
    });
    const raceSessions: Array<{ closed: boolean }> = [];
    const raceTopologies: MonorepoRecordingTopology[] = [];
    const raceWatch = new WorkspaceProjectWatch(
      {},
      {
        onChange: () => {},
        onError: (location, error) => {
          throw new Error(`unexpected race error on ${location}`, {
            cause: error,
          });
        },
        onFailure: (error) => {
          throw new Error("unexpected race failure", { cause: error });
        },
      },
      {
        check: () => {
          ++syncCalls;
          return { diagnostics: [], status: 0, stderr: "", stdout: "" };
        },
        checkAsync: async () => {
          throw new Error("one-shot checkAsync unused");
        },
        createSession: () => {
          ++createdSessions;
          const record = {
            closed: false,
            async run(options: RunBuildOptions): Promise<TtscBuildResult> {
              if (options.tsconfig === pkgB.tsconfig) {
                bStarted();
                await bGate;
              }
              return {
                diagnostics: [],
                status: 0,
                stderr: "",
                stdout: "ok\n",
              };
            },
            async close(): Promise<void> {
              record.closed = true;
            },
          };
          raceSessions.push(record);
          return record;
        },
        createTopology: (_options, callbacks) => {
          ++createdTopologies;
          const topology = new MonorepoRecordingTopology(callbacks, false);
          raceTopologies.push(topology);
          return topology;
        },
      },
    );

    const inFlight = raceWatch.checksAsync()(pkgA.tsconfig, [
      pkgB.tsconfig,
      pkgC.tsconfig,
    ]);
    await bStartedPromise;
    await raceWatch.close();
    if (rejectInFlight) failB(new Error("resident session closed"));
    else releaseB();
    const raceResult = await inFlight;
    assert.equal(
      createdSessions,
      1,
      "queued pkg-c must never spawn a resident session after close()",
    );
    assert.equal(raceSessions[0]!.closed, true);
    assert.equal(
      createdTopologies,
      1,
      "only pkg-b registers, before its check, and pkg-c never does",
    );
    assert.equal(raceTopologies[0]!.closed, true);
    assert.equal(
      raceResult.stderr,
      "",
      "shutdown mid-checksAsync must not spam stderr for remaining siblings",
    );

    // Post-close checksAsync() and checks() must spawn zero sessions/topologies.
    const postCloseAsync = await raceWatch.checksAsync()(pkgA.tsconfig, [
      pkgB.tsconfig,
      pkgC.tsconfig,
    ]);
    assert.equal(postCloseAsync.stderr, "");
    assert.equal(createdSessions, 1);
    const postCloseSync = raceWatch.checks()(pkgA.tsconfig, [pkgB.tsconfig]);
    assert.equal(postCloseSync.status, 2);
    assert.equal(syncCalls, 0);
    assert.equal(createdSessions, 1);
    assert.equal(createdTopologies, 1);
  }

  // Concurrent close() mid-settle: closing while pkg-b's refresh(false) is in flight
  // must prevent pkg-b's verify() and pkg-c's topology creation. Only projects
  // first checked synchronously register in settle.
  {
    let settleCreatedSessions = 0;
    let settleCreatedTopologies = 0;
    let settleVerifyCalls = 0;
    let refreshStarted!: () => void;
    let releaseRefresh!: () => void;
    const refreshStartedPromise = new Promise<void>((resolve) => {
      refreshStarted = resolve;
    });
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    const settleTopologies: Array<{ closed: boolean }> = [];
    const settleWatch = new WorkspaceProjectWatch(
      {},
      {
        onChange: () => {},
        onError: (location, error) => {
          throw new Error(`unexpected settle error on ${location}`, {
            cause: error,
          });
        },
        onFailure: (error) => {
          throw new Error("unexpected settle failure", { cause: error });
        },
      },
      {
        check: () => ({ diagnostics: [], status: 0, stderr: "", stdout: "" }),
        checkAsync: async () => {
          throw new Error("one-shot checkAsync unused");
        },
        createSession: () => {
          ++settleCreatedSessions;
          return {
            async run(
              options: RunBuildOptions,
              change: ResidentCheckWatchChange = {},
            ): Promise<TtscBuildResult> {
              if (change.reload === true) ++settleVerifyCalls;
              await options.onProjectInputs?.({
                files: [],
                globs: [],
                root: path.dirname(options.tsconfig!),
              } satisfies ITtscProjectInputSnapshot);
              return {
                diagnostics: [],
                status: 0,
                stderr: "",
                stdout: "ok\n",
              };
            },
            async close(): Promise<void> {},
          };
        },
        createTopology: (options) => {
          ++settleCreatedTopologies;
          const topology = {
            closed: false,
            membershipRevision: 0,
            beginBuild: () => 0,
            endBuild: () => {},
            followUnresolvedImports: async () => {},
            async refresh(): Promise<void> {
              if (options.tsconfig === pkgB.tsconfig) {
                refreshStarted();
                await refreshGate;
              }
            },
            async setDescriptorInputs(): Promise<void> {},
            async setExtraInputs(): Promise<void> {},
            async setProjectInputs(): Promise<void> {},
            async flushNotifications(): Promise<void> {},
            async whenIdle(): Promise<void> {},
            async close(): Promise<void> {
              topology.closed = true;
            },
          };
          settleTopologies.push(topology);
          return topology;
        },
      },
    );

    settleWatch.checks()(pkgA.tsconfig, [pkgB.tsconfig, pkgC.tsconfig]);
    assert.equal(settleCreatedTopologies, 0);
    const settling = settleWatch.settle();
    await refreshStartedPromise;
    await settleWatch.close();
    releaseRefresh();
    await settling;
    assert.equal(
      settleCreatedTopologies,
      1,
      "queued pkg-c must never create a topology after close() mid-settle",
    );
    assert.equal(settleTopologies[0]!.closed, true);
    assert.equal(
      settleVerifyCalls,
      0,
      "verify() must not run after close() mid-settle",
    );
    assert.equal(settleCreatedSessions, 0);
  }

  // verify() after a synchronous first check refreshes unit.topology when
  // programFiles grow quietly, and also fires onChange() when the result
  // (status/stdout) changed too, unless close() lands during refresh.
  const initialB: TtscBuildResult = {
    diagnostics: [],
    programFiles: [pkgB.indexTs],
    status: 0,
    stderr: "",
    stdout: "pkg-b initial\n",
  };
  for (const variant of ["quiet", "both"] as const) {
    let variantChanges = 0;
    let variantTopology: MonorepoRecordingTopology | undefined;
    let variantSession: MonorepoRecordingSession | undefined;
    const variantWatch = new WorkspaceProjectWatch(
      {},
      {
        onChange: () => {
          ++variantChanges;
        },
        onError: (location, error) => {
          throw new Error(`unexpected verify-${variant} error on ${location}`, {
            cause: error,
          });
        },
        onFailure: (error) => {
          throw new Error(`unexpected verify-${variant} failure`, {
            cause: error,
          });
        },
      },
      {
        check: () => initialB,
        checkAsync: async () => {
          throw new Error("one-shot checkAsync unused");
        },
        createSession: () =>
          (variantSession = new MonorepoRecordingSession(
            (_config, _options, change) => {
              assert.equal(change.reload, true, "only verify() runs a session");
              return variant === "quiet"
                ? { ...initialB, programFiles: [pkgB.indexTs, addedInB] }
                : {
                    diagnostics: [],
                    programFiles: [pkgB.indexTs, addedInB],
                    status: 2,
                    stderr: "pkg-b error after added file\n",
                    stdout: "pkg-b changed\n",
                  };
            },
          )),
        createTopology: (_options, callbacks) => {
          variantTopology = new MonorepoRecordingTopology(callbacks, false);
          return variantTopology;
        },
      },
    );

    assert.equal(
      variantWatch.checks()(pkgA.tsconfig, [pkgB.tsconfig]).status,
      0,
    );
    await variantWatch.settle();
    assert.deepEqual(
      variantSession!.changes,
      [{ reload: true }],
      "a synchronous first check is verified exactly once",
    );
    assert.deepEqual(
      variantTopology!.refreshes,
      [
        { notify: false, programFiles: undefined, revision: undefined },
        { notify: true, programFiles: [pkgB.indexTs, addedInB], revision: 0 },
      ],
      `verify() must refresh topology with grown programFiles (${variant})`,
    );
    assert.equal(
      variantChanges,
      variant === "quiet" ? 0 : 1,
      "verify() fires onChange() only when the result itself changed",
    );
    const replayed = await variantWatch.checksAsync()(pkgA.tsconfig, [
      pkgB.tsconfig,
    ]);
    if (variant === "quiet") {
      assert.equal(replayed.status, 0);
      assert.ok(replayed.stdout.includes("pkg-b initial"));
    } else {
      assert.equal(replayed.status, 2);
      assert.ok(replayed.stdout.includes("pkg-b changed"));
      assert.ok(replayed.stderr.includes("pkg-b error after added file"));
    }
    assert.equal(variantSession!.changes.length, 1, "the replay runs nothing");
    await variantWatch.close();
  }

  // Closing while verify()'s topology.refresh(true, ...) is awaiting must suppress onChange().
  {
    let closeRaceChanges = 0;
    let verifyRefreshStarted!: () => void;
    let releaseVerifyRefresh!: () => void;
    const verifyRefreshStartedPromise = new Promise<void>((resolve) => {
      verifyRefreshStarted = resolve;
    });
    const verifyRefreshGate = new Promise<void>((resolve) => {
      releaseVerifyRefresh = resolve;
    });
    const verifyCloseWatch = new WorkspaceProjectWatch(
      {},
      {
        onChange: () => {
          ++closeRaceChanges;
        },
        onError: (location, error) => {
          throw new Error(`unexpected verify-close error on ${location}`, {
            cause: error,
          });
        },
        onFailure: (error) => {
          throw new Error("unexpected verify-close failure", { cause: error });
        },
      },
      {
        check: () => ({
          diagnostics: [],
          programFiles: [pkgB.indexTs],
          status: 0,
          stderr: "",
          stdout: "initial\n",
        }),
        checkAsync: async () => {
          throw new Error("one-shot checkAsync unused");
        },
        createSession: () =>
          new MonorepoRecordingSession(() => ({
            diagnostics: [],
            programFiles: [pkgB.indexTs, addedInB],
            status: 2,
            stderr: "err\n",
            stdout: "changed\n",
          })),
        createTopology: () => ({
          membershipRevision: 0,
          beginBuild: () => 0,
          endBuild: () => {},
          followUnresolvedImports: async () => {},
          async refresh(notify: boolean): Promise<void> {
            if (notify) {
              verifyRefreshStarted();
              await verifyRefreshGate;
            }
          },
          async setDescriptorInputs(): Promise<void> {},
          async setExtraInputs(): Promise<void> {},
          async setProjectInputs(): Promise<void> {},
          async flushNotifications(): Promise<void> {},
          async whenIdle(): Promise<void> {},
          async close(): Promise<void> {},
        }),
      },
    );

    verifyCloseWatch.checks()(pkgA.tsconfig, [pkgB.tsconfig]);
    const settlingClose = verifyCloseWatch.settle();
    await verifyRefreshStartedPromise;
    await verifyCloseWatch.close();
    releaseVerifyRefresh();
    await settlingClose;
    assert.equal(
      closeRaceChanges,
      0,
      "verify() must not fire onChange() after close() completes during topology.refresh()",
    );
  }
}

class MonorepoRecordingSession {
  public readonly changes: ResidentCheckWatchChange[] = [];
  public closed = false;

  public constructor(
    private readonly handler: (
      config: string,
      options: RunBuildOptions,
      change: ResidentCheckWatchChange,
    ) => TtscBuildResult,
  ) {}

  public async run(
    options: RunBuildOptions,
    change: ResidentCheckWatchChange = {},
  ): Promise<TtscBuildResult> {
    const config = options.tsconfig!;
    this.changes.push(change);
    await options.onProjectInputs?.({
      files: [],
      globs: [],
      reloadFiles: [path.join(path.dirname(config), "lint.config.ts")],
      root: path.dirname(config),
    } satisfies ITtscProjectInputSnapshot);
    return this.handler(config, options, change);
  }

  public async close(): Promise<void> {
    this.closed = true;
  }
}

class MonorepoRecordingTopology implements ReturnType<
  WorkspaceProjectWatch.Operations["createTopology"]
> {
  public readonly refreshes: Array<{
    notify: boolean;
    mode?: "reportFailed" | "reportFollows";
    programFiles?: readonly string[];
    revision?: number;
  }> = [];
  public readonly membershipRevision = 0;
  public closed = false;

  public constructor(
    public readonly callbacks: WatchTopologyWorkerProtocol.Callbacks,
    private refuseFirst: boolean,
  ) {}

  public beginBuild(): number {
    return this.membershipRevision;
  }

  public endBuild(): void {}

  public async followUnresolvedImports(): Promise<void> {}

  public async refresh(
    notify: boolean,
    programFiles?: readonly string[],
    revision?: number,
    mode?: "reportFailed" | "reportFollows",
  ): Promise<void> {
    this.refreshes.push({
      notify,
      programFiles,
      revision,
      ...(mode === undefined ? {} : { mode }),
    });
    if (this.refuseFirst) {
      this.refuseFirst = false;
      throw new Error("initial topology registration refused");
    }
  }

  public async setDescriptorInputs(): Promise<void> {}

  public async setExtraInputs(): Promise<void> {}

  public async setProjectInputs(): Promise<void> {}

  public async flushNotifications(): Promise<void> {}

  public async whenIdle(): Promise<void> {}

  public async close(): Promise<void> {
    this.closed = true;
  }
}
