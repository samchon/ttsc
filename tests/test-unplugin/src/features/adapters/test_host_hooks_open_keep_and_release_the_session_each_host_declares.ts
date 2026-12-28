import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { HostWatchBridge } from "../../../../../packages/unplugin/src/core/bridge/HostWatchBridge";
import { fallbackToolDirectoryLocation } from "../../../../../packages/unplugin/src/core/bridge/fallbackToolDirectoryLocation";
import { hostToolDirectory } from "../../../../../packages/unplugin/src/core/bridge/hostToolDirectory";
import { prepareProjectRecordDirectory } from "../../../../../packages/unplugin/src/core/bridge/prepareProjectRecordDirectory";
import { projectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/projectRecordFile";
import { projectSignals } from "../../../../../packages/unplugin/src/core/bridge/projectSignals";
import { createTtscPluginOptions } from "../../../../../packages/unplugin/src/core/createTtscPluginOptions";
import { resolveOptions } from "../../../../../packages/unplugin/src/core/options/resolveOptions";
import { SHARED_BUILD_TRANSFORM_CACHES } from "../../../../../packages/unplugin/src/core/transform/cache/SHARED_BUILD_TRANSFORM_CACHES";
import { shareTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/session/shareTtscTransformCache";
import type { ViteServeInputWatch } from "../../../../../packages/unplugin/src/core/vite/ViteServeInputWatch";
import { TTSC_SOURCE_MAP_STASH } from "../../../../../packages/unplugin/src/core/webpack/TTSC_SOURCE_MAP_STASH";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { waitFor } from "../../internal/adapter-vite-serve/waitFor";
import { createSuppliedCompilerProject } from "../../internal/transform-project-cache/createSuppliedCompilerProject";

/**
 * Verifies each host's hooks over one session: what they open, how many
 * compiles a module costs, which channel a delivery is handed to, and what the
 * session's end releases.
 *
 * A pass boundary taken for a session end compiles the project again on every
 * rebuild (samchon/ttsc#1300, samchon/ttsc#1301), and an end taken for a pass
 * boundary keeps every watcher open. Each host names the two differently. A
 * watch that does not hold its compiler loads the project again after a pause.
 *
 * 1. Build once and again with Rollup, Rolldown and Vite, without a watcher. Then
 *    run two passes of each watching build, and close its watcher.
 * 2. Serve with Vite, with and without a watcher, over an overlapping restart.
 * 3. Run a webpack, an Rspack and a Farm session, and count how often a Farm pass
 *    qualifies its fallback storage (samchon/ttsc#2444). Deliver a module whose
 *    output no cache may hold, and start webpack passes over records that
 *    cannot be proven, and then can.
 * 4. Build one project in two workers and outside a pool. Hold a watching host's
 *    manifest write through delivery and restart after it finishes.
 * 5. Refuse a bridge its close, a build its file channel and a record its write.
 *
 * @evidence contracts/testing.md#behavioral-verification Real plugin hooks use a supplied compiler, bridge and serve observer. The store waits at the native manifest move until all module deliveries finish. Restart checks compilation counts after the move.
 * @evidence contracts/testing.md#independent-expectations Every call list and compile count is written from the host's documented lifecycle, not read from the plugin.
 * @evidence contracts/testing.md#distinguishing-cases One-shot and watching builds, a watching and a watcherless server, overlapping containers, declared polling, hosts with and without a cache the plugin answers, and a dependency list that is a set beside one whose every question costs a copy.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. The working directory and the environment are parameters, and no process or native watch opens.
 */
export async function test_host_hooks_open_keep_and_release_the_session_each_host_declares(): Promise<void> {
  // Every session is a row with a project of its own.
  const ledger = new TestFailureLedger();
  await assertBuilds(ledger);
  await assertRecordPatterns(ledger);
  await assertServers(ledger);
  await assertCompilers(ledger);
  await ledger.rowAsync("refused records", assertRefusedRecords);
  await assertRefusedClose(ledger);
  await ledger.rowAsync("an ended build", assertEndedBuild);
  await ledger.rowAsync("a record that keeps its bytes", assertKeptRecord);
  await assertFarm(ledger);
  await assertVolatile(ledger);
  await assertBuildWorkers(ledger);
  await assertRestarts(ledger);
  ledger.throwIfFailed("a host's session went wrong");
}

const ROLLUP = { rollupVersion: "4.0.0" };
const ROLLDOWN = { rolldownVersion: "1.0.0", rollupVersion: "4.0.0" };

/** One plugin instance of a framework, and the ledger of what it asks for. */
function createSession(
  framework: "farm" | "rolldown" | "rollup" | "rspack" | "vite" | "webpack",
  environment: NodeJS.ProcessEnv = {},
) {
  const project = createSuppliedCompilerProject();
  const calls: string[] = [];
  const qualified: string[] = [];
  const state = { owed: false, stuck: false };
  let sequence = 0;
  const begin = (owner: string) => (): number => {
    sequence += 1;
    calls.push(`${owner} begin ${sequence}`);
    return sequence;
  };
  const record = projectRecordFile(
    hostToolDirectory(project.root),
    path.join(project.root, "tsconfig.json"),
  );
  const bridge: HostWatchBridge = {
    begin: begin("bridge"),
    changed: (file) => void calls.push(`bridge changed ${path.basename(file)}`),
    close: async () => {
      calls.push("bridge close");
      if (state.stuck) throw new Error("supplied refusal");
    },
    compiled: (depends, completed) =>
      void calls.push(
        depends === undefined
          ? `bridge compiled${completed === false ? " failed" : ""}`
          : `bridge compiled ${depends(record)} ${depends("other")}`,
      ),
    owes: (file, module) => {
      assert.equal(file, record);
      assert.deepEqual(module, {
        file: project.file("a.ts"),
        state: "a.ts delivered",
      });
      return state.owed;
    },
    register: (file, _inputs, failed, startedAt, _private, _must, delivery) => {
      assert.equal(file, record);
      calls.push(`bridge register ${startedAt}${failed ? " failed" : ""}`);
      return `${path.basename(delivery!.file)} delivered`;
    },
  };
  const serve: ViteServeInputWatch = {
    attach: () => void calls.push("serve attach"),
    begin: begin("serve"),
    dispose: async () => void calls.push("serve dispose"),
    forget: (file) => void calls.push(`serve forget ${path.basename(file)}`),
    replace: (file, _inputs, failed, startedAt) =>
      void calls.push(
        `serve replace ${path.basename(file)} ${startedAt}${failed ? " failed" : ""}`,
      ),
  };
  const raw = createTtscPluginOptions(
    { project: path.join(project.root, "tsconfig.json") },
    { framework } as never,
    {
      createCache: () => project.cache,
      createServeInputs: () => serve,
      cwd: () => project.root,
      environment,
      farmFallback: (root) => {
        qualified.push(root);
        return undefined;
      },
      openBridge: (root, _operations, polling, announce, host) => {
        assert.equal(root, project.root);
        assert.deepEqual(host, {
          modules: ["farm", "rspack", "webpack"].includes(framework),
          passes: framework !== "farm",
        });
        calls.push(
          `bridge open${polling ? " polling" : ""}${announce ? " announcing" : ""}`,
        );
        return bridge;
      },
    },
  );
  const watched: string[] = [];
  return {
    asked: () => project.asked().length,
    /** Calls since the last look. */
    calls: () => calls.splice(0),
    /** The context of a host with one file channel. */
    context: (meta: object) => ({
      addWatchFile: (file: string) => void watched.push(file),
      meta,
    }),
    project,
    /** Farm roots whose fallback storage was qualified since the last look. */
    qualified: () => qualified.splice(0),
    raw,
    record,
    /** The file that runs every module, and the one that runs `name`. */
    signals: (name: string): [string, string] => [
      projectSignals.ofProject(record),
      projectSignals.ofModule(record, project.file(name)),
    ],
    state,
    transform: async (self: unknown, name: string) => {
      const result = (await run(
        raw.transform,
        self,
        project.read(name),
        project.file(name),
      )) as { code: string; meta?: Record<string, unknown> };
      assert.equal(result.code, `/* compiled */ ${project.read(name)}`);
      return result.meta;
    },
    /** Files handed to the host since the last look. */
    watched: () => watched.splice(0),
  };
}

/** Call a hook on its host's context. */
function run(hook: unknown, self: unknown, ...values: unknown[]): unknown {
  assert.equal(typeof hook, "function");
  return (hook as (...values: unknown[]) => unknown).call(self, ...values);
}

async function assertBuilds(ledger: TestFailureLedger): Promise<void> {
  for (const { framework, meta, polls, vite } of [
    { framework: "rollup", meta: ROLLUP, polls: false, vite: false },
    { framework: "rolldown", meta: ROLLDOWN, polls: true, vite: false },
    { framework: "vite", meta: ROLLUP, polls: true, vite: true },
  ] as const) {
    // Rollup alone asks before it serves a module from its cache.
    const answered = framework !== "rolldown";

    // One-shot builds: no bridge opens, and one signal is the only file.
    const once = createSession(framework);
    try {
      const context = once.context({ ...meta, watchMode: false });
      const block = once.raw[framework] as Record<string, unknown>;
      if (vite)
        await run(block.configResolved, context, {
          build: {},
          command: "build",
          optimizeDeps: {},
          resolve: { alias: [{ find: "@lib", replacement: "/src" }] },
          root: once.project.root,
        });
      await run(once.raw.buildStart, context);
      const delivered = await once.transform(context, "a.ts");
      await once.transform(context, "b.ts");
      const [request, ...others] = once.project.asked();
      assert.equal(others.length, 0, `${framework}: one compile a build`);
      assert.equal(request!.reuse, undefined, "one build holds no compiler");
      const alias: string[] | undefined = JSON.parse(request!.config)
        .compilerOptions?.paths?.["@lib"];
      assert.equal(
        alias && path.resolve(alias[0]!),
        vite ? path.join(once.project.root, "src") : undefined,
        `${framework}: an alias belongs to the root of its host`,
      );
      const [signal] = once.signals("a.ts");
      assert.deepEqual(once.watched(), [signal, signal], framework);
      const kept = delivered?.[once.raw.name] as
        | { record: { file: string } }
        | undefined;
      assert.equal(kept?.record.file, answered ? once.record : undefined);
      assert.equal(
        await run(
          once.raw.transform,
          context,
          "",
          `${once.project.file("a.ts")}?raw`,
        ),
        undefined,
        "a wrapper of the host is not the file's program",
      );
      await run(block.buildEnd, context);
      assert.deepEqual(once.calls(), vite ? ["serve dispose"] : [], framework);
      // The next environment or config is built from the same generation.
      assert.equal(once.project.cache.size, 1, framework);
      await run(once.raw.buildStart, context);
      await once.transform(context, "a.ts");
      assert.equal(once.asked(), 0, `${framework}: the next build`);
      once.project.write("a.ts", "export const a = 22;\n");
      await run(block.buildEnd, context);
      await run(once.raw.buildStart, context);
      await once.transform(context, "a.ts");
      assert.equal(once.asked(), 1, `${framework}: an edit between builds`);
    } catch (cause) {
      ledger.add(new Error(`${framework}, one-shot builds`, { cause }));
    } finally {
      once.project.release();
    }

    // A watching build: one bridge and one generation over its passes.
    const watching = createSession(
      framework,
      framework === "rolldown" ? { CHOKIDAR_USEPOLLING: "true" } : {},
    );
    try {
      const context = watching.context({ ...meta, watchMode: true });
      const block = watching.raw[framework] as Record<string, unknown>;
      const ended = vite ? ["serve dispose"] : [];
      if (vite)
        await run(block.configResolved, context, {
          build: { watch: { chokidar: { usePolling: true } } },
          command: "build",
          optimizeDeps: {},
          resolve: { alias: [] },
          root: watching.project.root,
        });
      await run(watching.raw.buildStart, context);
      assert.deepEqual(
        watching.calls(),
        [`bridge open${polls ? " polling" : ""}`, "bridge begin 1"],
        framework,
      );
      const meta1 = await watching.transform(context, "a.ts");
      await watching.transform(context, "b.ts");
      assert.deepEqual(watching.calls(), [
        "bridge register 1",
        "bridge register 1",
      ]);
      const [signal] = watching.signals("a.ts");
      assert.deepEqual(watching.watched(), [signal, signal]);
      const [opened, ...more] = watching.project.asked();
      assert.equal(more.length, 0);
      const lease = opened!.reuse?.lease;
      assert.ok(lease, `${framework}: a watch holds its compiler at once`);
      if (answered) {
        const ask = (): unknown =>
          run(block.shouldTransformCachedModule, context, {
            id: watching.project.file("a.ts"),
            meta: meta1,
          });
        assert.equal(ask(), null, "a module of the current generation");
        watching.state.owed = true;
        assert.equal(ask(), true, "a signal is still owed");
        watching.state.owed = false;
      } else assert.equal(block.shouldTransformCachedModule, undefined);
      await run(block.buildEnd, context);
      assert.deepEqual(
        watching.calls(),
        ["bridge compiled", ...ended],
        `${framework}: a pass ended`,
      );
      assert.equal(watching.project.cache.size, 1, framework);

      watching.project.write("a.ts", "export const a = 22;\n");
      await run(block.watchChange, context, watching.project.file("a.ts"), {
        event: "update",
      });
      assert.deepEqual(watching.calls(), ["bridge changed a.ts"]);
      assert.deepEqual(watching.watched(), []);
      await run(watching.raw.buildStart, context);
      assert.deepEqual(
        watching.watched(),
        [signal],
        `${framework}: the host forgets a plugin's file with each build`,
      );
      await watching.transform(context, "a.ts");
      assert.deepEqual(
        watching.calls(),
        ["bridge begin 2", "bridge register 2"],
        `${framework}: the bridge stays open`,
      );
      const [rebuilt, ...repeated] = watching.project.asked();
      assert.equal(repeated.length, 0);
      assert.equal(rebuilt!.reuse?.previous?.type, "success", framework);
      assert.equal(rebuilt!.reuse?.lease, lease, `${framework}: and keeps it`);

      await run(block.buildEnd, context, new Error("supplied failure"));
      assert.deepEqual(watching.calls(), ["bridge compiled failed", ...ended]);

      await run(block.closeWatcher, context);
      assert.deepEqual(watching.calls(), [...ended, "bridge close"], framework);
      // Rollup's lease outlives the watcher; Vite's watching build owns its own.
      assert.equal(watching.project.cache.size, vite ? 0 : 1, framework);
    } catch (cause) {
      ledger.add(new Error(`${framework}, a watching build`, { cause }));
    } finally {
      watching.project.release();
    }
  }
}

/** Only Rollup's watcher, behind Vite, passes over the records unless told. */
async function assertRecordPatterns(ledger: TestFailureLedger): Promise<void> {
  for (const [meta, prepared] of [
    [ROLLUP, true],
    [ROLLDOWN, false],
  ] as const) {
    const session = createSession("vite");
    try {
      const watch = {};
      const config = {
        build: { watch },
        command: "build",
        optimizeDeps: {},
        resolve: { alias: [] },
        root: session.project.root,
      };
      await run(
        (session.raw.vite as Record<string, unknown>).configResolved,
        session.context(meta),
        config,
      );
      assert.equal(config.build.watch !== watch, prepared);
    } catch (cause) {
      ledger.add(new Error(`record patterns, told: ${prepared}`, { cause }));
    } finally {
      session.project.release();
    }
  }
}

async function assertServers(ledger: TestFailureLedger): Promise<void> {
  for (const watch of [{}, null]) {
    const session = createSession("vite");
    try {
      const vite = session.raw.vite as Record<string, unknown>;
      const refuse = () => assert.fail("a compiler input is no import");
      const [old, next] = [{}, {}].map(() => ({
        addWatchFile: refuse,
        meta: ROLLDOWN,
      }));
      const optimizeDeps: {
        rolldownOptions?: {
          plugins: {
            transform(source: string, file: string): Promise<{ code: string }>;
          }[];
        };
      } = {};
      await run(vite.configResolved, old, {
        command: "serve",
        optimizeDeps,
        resolve: { alias: [] },
        root: session.project.root,
        server: { watch },
      });
      await run(vite.configureServer, old, {});
      await run(session.raw.buildStart, old);
      await run(session.raw.buildStart, next);
      assert.deepEqual(session.calls(), ["serve attach"]);

      const heard = (name: string, at: number): string[] =>
        watch === null
          ? []
          : [`serve begin ${at}`, `serve replace ${name} ${at}`];
      assert.equal(await session.transform(old, "a.ts"), undefined);
      assert.deepEqual(session.calls(), heard("a.ts", 1));
      const scanned = await optimizeDeps.rolldownOptions!.plugins[0]!.transform(
        session.project.read("b.ts"),
        session.project.file("b.ts"),
      );
      assert.equal(
        scanned.code,
        `/* compiled */ ${session.project.read("b.ts")}`,
      );
      assert.deepEqual(session.calls(), heard("b.ts", 2));
      const requests = session.project.asked();
      assert.equal(requests.length, 1, "the scan shares the generation");
      assert.equal(
        requests[0]!.reuse?.lease !== undefined,
        watch !== null,
        "only a server that hears edits holds its compiler",
      );
      if (watch !== null) {
        session.project.write("a.ts", "export const a = 22;\n");
        await session.transform(old, "a.ts");
        assert.deepEqual(session.calls(), heard("a.ts", 3));
        assert.equal(session.asked(), 1);
      }

      const file = `${session.project.file("a.ts")}?v=1`;
      await run(vite.watchChange, old, file, { event: "update" });
      assert.deepEqual(session.calls(), []);
      await run(vite.watchChange, old, file, { event: "delete" });
      assert.deepEqual(session.calls(), ["serve forget a.ts"]);

      await run(vite.buildEnd, old);
      assert.deepEqual(session.calls(), [], "a restarted server still runs");
      assert.equal(session.project.cache.size, 1);
      await run(vite.buildEnd, next);
      assert.deepEqual(session.calls(), ["serve dispose"]);
      assert.equal(session.project.cache.size, 0);
    } catch (cause) {
      const kind = watch === null ? "a watcherless" : "a watching";
      ledger.add(new Error(`${kind} server`, { cause }));
    } finally {
      session.project.release();
    }
  }
}

async function assertCompilers(ledger: TestFailureLedger): Promise<void> {
  for (const framework of ["webpack", "rspack"] as const)
    for (const watchMode of [true, false]) {
      const session = createSession(framework);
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
        run(session.raw[framework], undefined, compiler);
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
        await run(session.raw.buildStart, context);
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

/**
 * A record nothing can prove stops every start, and one proof serves the later
 * passes of a session. Only the pass that opens the session dates its signals
 * before the build. From then on the host's watcher has to hear them, and it
 * takes no file older than the build.
 */
async function assertRefusedRecords(): Promise<void> {
  const session = createSession("webpack");
  const toolDirectory = fallbackToolDirectoryLocation(session.project.root);
  assert.ok(toolDirectory);
  try {
    const records = path.join(toolDirectory, "records");
    prepareProjectRecordDirectory(records, true);
    const blocked = path.join(records, "blocked.json");
    fs.mkdirSync(blocked);
    const fsStartTime = Date.now() - 2_000;
    const context = {
      getNativeBuildContext: () => ({
        compiler: { fsStartTime, watchMode: true },
        framework: "webpack",
      }),
    };
    // Every proof moves a signal whose record is gone.
    const [orphan] = session.signals("a.ts");
    projectSignals.ensure(orphan, "");
    const heard = () => fs.statSync(orphan).mtimeMs > fsStartTime;
    const start = () => run(session.raw.buildStart, context);
    const refused = /unsafe private project records/;
    assert.throws(start, refused);
    assert.equal(heard(), false, "the host decides after the first pass");
    assert.throws(start, refused, "the next start proves them again");
    assert.equal(heard(), true, "a later pass is left to the watcher");
    assert.deepEqual(session.calls(), [
      "bridge open",
      "bridge begin 1",
      "bridge begin 2",
    ]);
    fs.rmdirSync(blocked);
    start();
    fs.mkdirSync(blocked);
    start();
    assert.deepEqual(session.calls(), ["bridge begin 3", "bridge begin 4"]);
  } finally {
    session.project.release();
    fs.rmSync(toolDirectory, { force: true, recursive: true });
  }
}

/**
 * Neither compiler hook can await the bridge. A refused close must not end the
 * process as an unhandled rejection, nor stay with the next session.
 */
async function assertRefusedClose(ledger: TestFailureLedger): Promise<void> {
  for (const framework of ["webpack", "rspack"] as const)
    for (const end of ["watchClose", "shutdown"])
      await ledger.rowAsync(`${framework}, a refused ${end}`, async () => {
        const session = createSession(framework);
        try {
          const hooks: Record<string, () => void> = {};
          const names = ["done", "shutdown", "watchClose", "watchRun"];
          run(session.raw[framework], undefined, {
            hooks: Object.fromEntries(
              names.map((name) => [
                name,
                {
                  tap: (_plugin: string, callback: () => void) => {
                    hooks[name] = callback;
                  },
                },
              ]),
            ),
            options: { module: { rules: [] } },
            watchMode: true,
          });
          session.state.stuck = true;
          for (const pass of [1, 2]) {
            hooks.watchRun!();
            hooks[end]!();
            assert.deepEqual(session.calls(), [
              "bridge open",
              `bridge begin ${pass}`,
              "bridge close",
            ]);
          }
        } finally {
          session.project.release();
        }
      });
}

/** A build that ended refuses files, so the module's own build takes them. */
async function assertEndedBuild(): Promise<void> {
  const session = createSession("rollup");
  try {
    const meta = { ...ROLLUP, watchMode: false };
    let refused = 0;
    await run(session.raw.buildStart, {
      addWatchFile: () => {
        refused += 1;
        throw new Error("the build has ended");
      },
      meta,
    });
    await session.transform(session.context(meta), "a.ts");
    assert.equal(refused, 1, "the build in progress is asked first");
    assert.deepEqual(session.watched(), [session.signals("a.ts")[0]]);
  } finally {
    session.project.release();
  }
}

/**
 * A module handed a record that could not take its state proves nothing by it,
 * so Rollup's cache must not serve the module. The state goes to the storage of
 * this user first, so both places have to refuse it.
 */
async function assertKeptRecord(): Promise<void> {
  // No permission stops the superuser.
  if (process.getuid?.() === 0) return;
  const session = createSession("rollup");
  const fallback = fallbackToolDirectoryLocation(session.project.root);
  assert.ok(fallback);
  const records = [
    session.record,
    projectRecordFile(
      fallback,
      path.join(session.project.root, "tsconfig.json"),
    ),
  ];
  try {
    const context = session.context({ ...ROLLUP, watchMode: false });
    await run(session.raw.buildStart, context);
    for (const record of records) {
      prepareProjectRecordDirectory(
        path.dirname(record),
        record !== session.record,
      );
      fs.writeFileSync(record, "{}");
      fs.chmodSync(record, 0o444);
    }
    const delivered = await session.transform(context, "a.ts");
    for (const record of records)
      assert.equal(fs.readFileSync(record, "utf8"), "{}");
    assert.deepEqual(delivered, { [session.raw.name]: null });
    assert.deepEqual(session.watched(), [session.signals("a.ts")[0]]);
  } finally {
    for (const record of records)
      if (fs.existsSync(record)) fs.chmodSync(record, 0o600);
    session.project.release();
  }
}

async function assertFarm(ledger: TestFailureLedger): Promise<void> {
  for (const [compilation, watches] of [
    [{ mode: "development" }, true],
    [{ mode: "production", watch: {} }, true],
    [{ mode: "production", watch: false }, false],
    [{ mode: "production" }, false],
  ] as const) {
    const session = createSession("farm");
    try {
      const farm = session.raw.farm as unknown as Record<string, unknown> & {
        updateModules: { executor(): void };
      };
      const config = { compilation, root: session.project.root };
      assert.equal(
        run(farm.config, undefined, config),
        config,
        "a root that holds records keeps Farm's cache",
      );
      run(farm.configResolved, undefined, config);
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
      await run(session.raw.buildStart, context);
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
      await run(session.raw.buildStart, context);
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

/**
 * Next's webpack build worker runs the server, edge and client compilers each
 * in a process of its own (samchon/ttsc#2552).
 */
async function assertBuildWorkers(ledger: TestFailureLedger): Promise<void> {
  for (const [framework, shares, compiles] of [
    ["webpack", true, 1],
    ["rspack", true, 1],
    ["webpack", false, 2],
    ["rollup", true, 2],
  ] as const) {
    const project = createSuppliedCompilerProject();
    const store = TestProject.tmpdir("ttsc-unplugin-build-worker-");
    const options = { project: path.join(project.root, "tsconfig.json") };
    try {
      for (const _process of ["server", "client"]) {
        // Every process starts with no cache of its own.
        SHARED_BUILD_TRANSFORM_CACHES.delete(
          JSON.stringify(resolveOptions(options)),
        );
        const raw = createTtscPluginOptions(options, { framework } as never, {
          createCache: () => {
            const { cache } = project.worker(store);
            shareTtscTransformCache(cache, undefined);
            return cache;
          },
          createServeInputs: () => ({}) as ViteServeInputWatch,
          cwd: () => project.root,
          environment: {},
          farmFallback: () => undefined,
          openBridge: () => assert.fail("nothing watches"),
          ...(shares ? { session: store } : {}),
        });
        const context =
          framework === "rollup"
            ? {
                addWatchFile: () => undefined,
                meta: { ...ROLLUP, watchMode: false },
              }
            : {
                getNativeBuildContext: () => ({
                  compiler: { watchMode: false },
                  framework,
                  loaderContext: { addDependency: () => undefined },
                }),
              };
        await run(raw.buildStart, context);
        for (const name of ["a.ts", "b.ts"]) {
          const result = (await run(
            raw.transform,
            context,
            project.read(name),
            project.file(name),
          )) as { code: string };
          assert.equal(result.code, `/* compiled */ ${project.read(name)}`);
        }
      }
      assert.equal(
        project.asked().length,
        compiles,
        `${framework} ${shares ? "in" : "outside"} a session`,
      );
    } catch (cause) {
      ledger.add(
        new Error(`${framework} workers, sharing: ${shares}`, { cause }),
      );
    } finally {
      project.release();
    }
  }
}

/**
 * Start a session again on an unchanged project (samchon/ttsc#2666). A watching
 * one serves what the last one stored, its edits included; a session that hears
 * no edit stores nothing.
 */
async function assertRestarts(ledger: TestFailureLedger): Promise<void> {
  for (const [framework, watches] of [
    ["vite", true],
    ["vite", false],
    ["rollup", true],
    ["rollup", false],
  ] as const) {
    const project = createSuppliedCompilerProject();
    const store = TestProject.tmpdir("ttsc-unplugin-restart-");
    const options = { project: path.join(project.root, "tsconfig.json") };
    let opened = 0;
    /** One process: deliver both modules, edit one if asked, and end. */
    const start = async (edit?: string): Promise<number> => {
      const release = Promise.withResolvers<void>();
      let moves = 0;
      const io: typeof fs.promises = {
        ...fs.promises,
        rename: async (from, to) => {
          if (String(to).endsWith(".json")) {
            moves++;
            await release.promise;
          }
          await fs.promises.rename(from, to);
        },
      };
      SHARED_BUILD_TRANSFORM_CACHES.delete(
        JSON.stringify(resolveOptions(options)),
      );
      const raw = createTtscPluginOptions(options, { framework } as never, {
        createCache: () => {
          const { cache } = project.worker(store, io);
          shareTtscTransformCache(cache, undefined);
          return cache;
        },
        createServeInputs: () => ({
          attach: () => undefined,
          begin: () => 1,
          dispose: async () => undefined,
          forget: () => undefined,
          replace: () => undefined,
        }),
        cwd: () => project.root,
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
        store: () => {
          opened += 1;
          return store;
        },
      });
      const block = raw[framework] as Record<string, unknown>;
      const context = {
        addWatchFile: () => undefined,
        meta: {
          ...(framework === "vite" ? ROLLDOWN : ROLLUP),
          watchMode: watches,
        },
      };
      const optimizeDeps: {
        rolldownOptions?: {
          plugins: { transform(source: string, file: string): unknown }[];
        };
      } = {};
      if (framework === "vite")
        await run(block.configResolved, context, {
          command: "serve",
          optimizeDeps,
          resolve: { alias: [] },
          root: project.root,
          server: { watch: watches ? {} : null },
        });
      const publishing = (): boolean =>
        fs.readdirSync(store).some((name) => name.endsWith(".lock.v3"));
      const deliver = async (
        name: string,
        transform: (source: string, file: string) => unknown,
      ): Promise<void> => {
        const result = (await transform(
          project.read(name),
          project.file(name),
        )) as { code: string };
        assert.equal(result.code, `/* compiled */ ${project.read(name)}`);
      };
      const pass = async () => {
        if (framework === "rollup") await run(raw.buildStart, context);
        for (const name of ["a.ts", "b.ts"])
          await deliver(name, (source, file) =>
            run(raw.transform, context, source, file),
          );
      };
      const deliverAll = async () => {
        if (framework === "vite") {
          await run(raw.buildStart, context);
          // The dependency scan asks for the first module of a server.
          await deliver("b.ts", (source, file) =>
            optimizeDeps.rolldownOptions!.plugins[0]!.transform(source, file),
          );
        }
        await pass();
        if (edit !== undefined) {
          project.write("a.ts", edit);
          await pass();
        }
      };
      // A fast write could finish before the first delivery. Hold the
      // manifest instead of inferring ordering from a lock sample (#3489).
      let settled = false;
      const finish = () => {
        settled = true;
      };
      const delivery = deliverAll();
      void delivery.then(finish, finish);
      try {
        await waitFor(
          () => settled && (moves !== 0 || !publishing()),
          "delivery waited for the manifest move",
        );
      } finally {
        release.resolve();
        try {
          await delivery;
        } finally {
          await waitFor(() => !publishing(), "the background publication");
          await run(block.buildEnd, context);
          if (watches && framework === "rollup")
            await run(block.closeWatcher, context);
        }
      }
      const compiles = project.asked().length;
      assert.equal(moves, watches ? compiles : 0, "missing manifest move");
      return compiles;
    };
    try {
      const label = `${framework} ${watches ? "with" : "without"} a watcher`;
      assert.equal(await start(), 1, label);
      assert.equal(await start(), watches ? 0 : 1, `${label}, restarted`);
      if (watches) {
        assert.equal(
          await start("export const a = 22;\n"),
          1,
          `${label}, edited`,
        );
        assert.equal(await start(), 0, `${label}, restarted after the edit`);
        assert.equal(opened, 4, "each session opens the store once");
      } else {
        assert.equal(opened, 0);
        assert.deepEqual(fs.readdirSync(store), [], `${label} stores nothing`);
      }
    } catch (cause) {
      ledger.add(
        new Error(`${framework} restarted, watching: ${watches}`, { cause }),
      );
    } finally {
      project.release();
    }
  }
}

async function assertVolatile(ledger: TestFailureLedger): Promise<void> {
  for (const framework of ["rollup", "webpack"] as const) {
    const session = createSession(framework);
    try {
      const { project } = session;
      project.answer = async () => ({
        ...project.compiled(),
        volatile: ["src/a.ts"],
      });
      const cacheable: boolean[] = [];
      const context =
        framework === "rollup"
          ? session.context({ ...ROLLUP, watchMode: false })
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
      await run(session.raw.buildStart, context);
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
