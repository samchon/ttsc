import assert from "node:assert/strict";
import fs from "node:fs";

import { projectSignals } from "../../../../../packages/unplugin/src/core/bridge/projectSignals";
import { TTSC_SOURCE_MAP_STASH } from "../../../../../packages/unplugin/src/core/webpack/TTSC_SOURCE_MAP_STASH";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import {
  ROLLUP_HOST_META,
  createHostHookSession,
  runHostHook,
} from "../../internal/createHostHookSession";

/**
 * Verifies webpack, Rspack, Farm and volatile-module host hooks open, maintain
 * and release the sessions their bundlers declare.
 *
 * Webpack, Rspack and Farm expose compiler hooks, per-module dependency
 * channels and source-map stashes rather than Rollup's `buildEnd`/`watchChange`
 * lifecycle. Volatile modules must opt out of both Rollup's cache metadata and
 * loader cacheability.
 *
 * 1. Run watching and one-shot webpack and Rspack sessions, checking signal dating
 *    before `make`, source-map stashing, dependency lists and single bridge
 *    shutdown.
 * 2. Run Farm development and production sessions and count fallback-storage
 *    qualifications across rebuilds (samchon/ttsc#2444).
 * 3. Deliver a volatile module on Rollup and webpack and assert only it is
 *    excluded from host caching.
 *
 * @evidence contracts/testing.md#behavioral-verification Real plugin hooks use a supplied compiler and bridge to exercise webpack, Rspack, Farm and volatile-module delivery contracts.
 * @evidence contracts/testing.md#independent-expectations Every hook sequence, compile count, fallback qualification count and cacheability answer follows the host's documented lifecycle rather than reading the plugin.
 * @evidence contracts/testing.md#distinguishing-cases Watching versus one-shot webpack/Rspack compilers, Set versus copying iterable fileDependencies, Farm development/watch/production modes, and volatile versus ordinary neighbor modules.
 * @evidence contracts/testing.md#execution-ownership One in-process unit with supplied compiler, bridge and host hooks. No bundler, compiler process or native watch opens, and every row collects failures through TestFailureLedger.
 */
export async function test_compiler_and_farm_host_hooks_own_their_sessions(): Promise<void> {
  const ledger = new TestFailureLedger();
  await assertCompilers(ledger);
  await assertFarm(ledger);
  await assertVolatile(ledger);
  ledger.throwIfFailed("webpack, Rspack or Farm host hooks went wrong");
}

async function assertCompilers(ledger: TestFailureLedger): Promise<void> {
  for (const framework of ["webpack", "rspack"] as const)
    for (const watchMode of [true, false]) {
      const session = createHostHookSession(framework);
      try {
        const hooks: Record<string, (value?: unknown) => void> = {};
        const tap = (name: string) => ({
          tap: (_plugin: string, callback: () => void) => {
            hooks[name] = callback;
          },
        });
        const rules: { use(data: { resource?: unknown }): unknown[] }[] = [];
        const compiler = {
          hooks: {
            done: tap("done"),
            invalid: tap("invalid"),
            run: tap("run"),
            shutdown: tap("shutdown"),
            watchClose: tap("watchClose"),
            watchRun: tap("watchRun"),
          },
          // Both hosts note the start of a build before they call a hook.
          fsStartTime: Date.now() - 2_000,
          options: { module: { rules } },
          watching: {
            startTime: Date.now() - 3_000,
            watchOptions: { ignored: /node_modules/, poll: 100 },
          },
          watchMode,
        };
        runHostHook(session.raw[framework], undefined, compiler);
        for (const [resource, loaders] of [
          ["/root/a.ts?query", 1],
          ["/root/a.css", 0],
          [null, 0],
        ] as const)
          assert.equal(rules[0]!.use({ resource }).length, loaders);

        const dependencies: string[] = [];
        const loaderContext = {
          addDependency: (file: string) => void dependencies.push(file),
        };
        const context = {
          addWatchFile: () => assert.fail("the loader owns the channel"),
          getNativeBuildContext: () => ({
            compiler,
            framework,
            loaderContext,
          }),
        };
        const { project } = session;
        const source = project.read("a.ts");
        project.answer = async () => ({
          ...project.compiled(),
          sourceMaps: {
            "src/a.ts": {
              mappings: "AAAA",
              names: [],
              sources: ["a.ts"],
              sourcesContent: [source],
              version: 3,
            },
          },
        });
        const only = (...calls: string[]) => (watchMode ? calls : []);
        // Before `make`, by which Rspack has validated its cache, a signal
        // whose record is gone has moved, and `buildStart` moves none again.
        const [orphan] = session.signals("a.ts");
        const text = () => fs.readFileSync(orphan, "utf8");
        projectSignals.ensure(orphan, "");
        const before = text();
        hooks[watchMode ? "watchRun" : "run"]!();
        const moved = text();
        assert.notEqual(moved, before, `${framework}: proven before make`);
        const early = compiler.watching.startTime - fs.statSync(orphan).mtimeMs;
        assert.ok(
          early > 0 && early < 1_000,
          `${framework}: moved ${early} ms before the build, not during it`,
        );
        assert.equal(projectSignals.move(orphan), true);
        assert.ok(
          fs.statSync(orphan).mtimeMs > compiler.fsStartTime,
          `${framework}: a later move belongs to the build`,
        );
        fs.writeFileSync(orphan, moved);
        assert.deepEqual(
          session.calls(),
          only("bridge open polling", "bridge begin 1"),
        );
        assert.equal(
          compiler.watching.watchOptions.ignored.test(orphan),
          !watchMode,
          "a watcher hears the signals",
        );
        await runHostHook(session.raw.buildStart, context);
        assert.equal(text(), moved, `${framework}: one proof a build`);
        assert.deepEqual(session.calls(), []);
        await session.transform(context, "a.ts");
        // The loader that runs next hands the map on, which this one cannot.
        const stashed = TTSC_SOURCE_MAP_STASH.get(loaderContext);
        assert.equal(stashed?.code, `/* compiled */ ${source}`);
        assert.deepEqual(stashed.map?.sourcesContent, [source]);
        TTSC_SOURCE_MAP_STASH.delete(loaderContext);
        await session.transform(context, "b.ts");
        assert.equal(TTSC_SOURCE_MAP_STASH.has(loaderContext), false);
        const requests = project.asked();
        assert.equal(requests.length, 1);
        assert.equal(requests[0]!.reuse?.lease !== undefined, watchMode);
        assert.deepEqual(dependencies, [
          ...session.signals("a.ts"),
          ...session.signals("b.ts"),
        ]);
        assert.deepEqual(
          session.calls(),
          only("bridge register 1", "bridge register 1"),
        );
        // Rspack copies its whole list for each question, so it is read once.
        let copies = 0;
        for (const fileDependencies of [
          new Set([session.record]),
          {
            has: () => assert.fail("a question copies the list"),
            *[Symbol.iterator]() {
              copies += 1;
              yield session.record;
            },
          },
        ])
          hooks.done!({ compilation: { fileDependencies } });
        assert.equal(copies, watchMode ? 1 : 0);
        assert.deepEqual(
          session.calls(),
          only("bridge compiled true false", "bridge compiled true false"),
        );
        // A change is named before its build, and a manual one names nothing.
        hooks.invalid!(project.file("a.ts"));
        hooks.invalid!(null);
        assert.deepEqual(session.calls(), only("bridge changed a.ts"));
        hooks.watchClose!();
        assert.deepEqual(session.calls(), only("bridge close"));
        hooks.shutdown!();
        assert.deepEqual(session.calls(), [], "one bridge closes once");
        assert.equal(session.project.cache.size, 1, "the lease outlives it");
      } catch (cause) {
        ledger.add(
          new Error(`${framework}, watching: ${watchMode}`, { cause }),
        );
      } finally {
        session.project.release();
      }
    }
}

async function assertFarm(ledger: TestFailureLedger): Promise<void> {
  for (const [compilation, watches] of [
    [{ mode: "development" }, true],
    [{ mode: "production", watch: {} }, true],
    [{ mode: "production", watch: false }, false],
    [{ mode: "production" }, false],
  ] as const) {
    const session = createHostHookSession("farm");
    try {
      const farm = session.raw.farm as unknown as Record<string, unknown> & {
        updateModules: { executor(): void };
      };
      const config = { compilation, root: session.project.root };
      assert.equal(
        runHostHook(farm.config, undefined, config),
        config,
        "a root that holds records keeps Farm's cache",
      );
      runHostHook(farm.configResolved, undefined, config);
      const handed: [string, string][] = [];
      const context = {
        addWatchFile: () => assert.fail("Farm relates a file to its module"),
        getNativeBuildContext: () => ({
          context: {
            addWatchFile: (module: string, file: string) =>
              void handed.push([module, file]),
          },
          framework: "farm",
        }),
      };
      const only = (...calls: string[]) => (watches ? calls : []);
      await runHostHook(session.raw.buildStart, context);
      assert.deepEqual(
        session.calls(),
        only("bridge open announcing", "bridge begin 1"),
        JSON.stringify(compilation),
      );
      await session.transform(context, "a.ts");
      assert.deepEqual(session.calls(), only("bridge register 1"));
      assert.deepEqual(
        handed,
        session
          .signals("a.ts")
          .map((signal) => [session.project.file("a.ts"), signal]),
      );
      await session.transform(context, "b.ts");
      assert.deepEqual(session.calls(), only("bridge register 1"));
      assert.deepEqual(
        session.qualified(),
        [session.project.root],
        "a pass qualifies the fallback once",
      );

      session.project.write("b.ts", "export const b = 22;\n");
      farm.updateModules.executor();
      await session.transform(context, "b.ts");
      assert.deepEqual(session.qualified(), [session.project.root]);
      assert.deepEqual(
        session.calls(),
        only("bridge begin 2", "bridge register 2"),
        "an update opens a pass",
      );
      assert.equal(session.asked(), 2);
      // Another compiler of the same plugin starts with a build of its own.
      await runHostHook(session.raw.buildStart, context);
      await session.transform(context, "b.ts");
      assert.deepEqual(session.qualified(), [session.project.root]);
      assert.equal(session.asked(), 0);
    } catch (cause) {
      ledger.add(new Error(`Farm ${JSON.stringify(compilation)}`, { cause }));
    } finally {
      session.project.release();
    }
  }
}

async function assertVolatile(ledger: TestFailureLedger): Promise<void> {
  for (const framework of ["rollup", "webpack"] as const) {
    const session = createHostHookSession(framework);
    try {
      const { project } = session;
      project.answer = async () => ({
        ...project.compiled(),
        volatile: ["src/a.ts"],
      });
      const cacheable: boolean[] = [];
      const context =
        framework === "rollup"
          ? session.context({ ...ROLLUP_HOST_META, watchMode: false })
          : {
              getNativeBuildContext: () => ({
                compiler: {},
                framework,
                loaderContext: {
                  addDependency: () => undefined,
                  cacheable: (value: boolean) => void cacheable.push(value),
                },
              }),
            };
      await runHostHook(session.raw.buildStart, context);
      const [refused, kept] = [
        await session.transform(context, "a.ts"),
        await session.transform(context, "b.ts"),
      ];
      if (framework === "rollup") {
        assert.equal(refused![session.raw.name], null, "no cache may hold it");
        assert.ok(kept![session.raw.name], "its neighbor keeps its record");
      } else assert.deepEqual(cacheable, [false]);
    } catch (cause) {
      ledger.add(new Error(`${framework}, a volatile module`, { cause }));
    } finally {
      session.project.release();
    }
  }
}
