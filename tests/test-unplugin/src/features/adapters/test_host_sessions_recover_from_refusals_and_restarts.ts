import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { fallbackToolDirectoryLocation } from "../../../../../packages/unplugin/src/core/bridge/fallbackToolDirectoryLocation";
import { prepareProjectRecordDirectory } from "../../../../../packages/unplugin/src/core/bridge/prepareProjectRecordDirectory";
import { projectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/projectRecordFile";
import { projectSignals } from "../../../../../packages/unplugin/src/core/bridge/projectSignals";
import { createTtscPluginOptions } from "../../../../../packages/unplugin/src/core/createTtscPluginOptions";
import { resolveOptions } from "../../../../../packages/unplugin/src/core/options/resolveOptions";
import { SHARED_BUILD_TRANSFORM_CACHES } from "../../../../../packages/unplugin/src/core/transform/cache/SHARED_BUILD_TRANSFORM_CACHES";
import { shareTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/session/shareTtscTransformCache";
import type { ViteServeInputWatch } from "../../../../../packages/unplugin/src/core/vite/ViteServeInputWatch";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { waitFor } from "../../internal/adapter-vite-serve/waitFor";
import {
  ROLLDOWN_HOST_META,
  ROLLUP_HOST_META,
  createHostHookSession,
  runHostHook,
} from "../../internal/createHostHookSession";
import { createSuppliedCompilerProject } from "../../internal/transform-project-cache/createSuppliedCompilerProject";

/**
 * Verifies host sessions handle refused records, refused closes, ended builds,
 * cross-worker sessions and watching restarts without leaking or recompiling.
 *
 * A host can refuse its file channel, its bridge close or its record write.
 * Separate Next build workers share a session store, and restarted watching
 * hosts adopt what the previous process published without holding up delivery.
 *
 * 1. Refuse private project records, bridge closes, an ended build's file channel
 *    and read-only record files.
 * 2. Build one project across two workers inside and outside a shared session
 *    (samchon/ttsc#2552).
 * 3. Hold a watching host's manifest rename through delivery and restart after it
 *    completes (samchon/ttsc#2666, #3489).
 *
 * @evidence contracts/testing.md#behavioral-verification Real plugin hooks run with a supplied compiler, bridge and store rename gate; restart assertions verify compile counts after the manifest move.
 * @evidence contracts/testing.md#independent-expectations Every refusal message, compile count and store file expectation follows the documented lifecycle and sharing rules rather than reading production internals.
 * @evidence contracts/testing.md#distinguishing-cases Blocked private records before and after recovery, refused watchClose versus shutdown, ended build fallback, read-only records, shared versus unshared webpack/Rspack/Rollup workers, and watching versus non-watching Vite/Rollup restarts.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over temporary directories and supplied hooks; no compiler process or native watch opens, and every scenario collects failures through TestFailureLedger.
 */
export async function test_host_sessions_recover_from_refusals_and_restarts(): Promise<void> {
  const ledger = new TestFailureLedger();
  await ledger.rowAsync("refused records", assertRefusedRecords);
  await assertRefusedClose(ledger);
  await ledger.rowAsync("an ended build", assertEndedBuild);
  await ledger.rowAsync("a record that keeps its bytes", assertKeptRecord);
  await assertBuildWorkers(ledger);
  await assertRestarts(ledger);
  ledger.throwIfFailed("host session refusal or restart checks failed");
}

/**
 * A record nothing can prove stops every start, and one proof serves the later
 * passes of a session. Only the pass that opens the session dates its signals
 * before the build. From then on the host's watcher has to hear them, and it
 * takes no file older than the build.
 */
async function assertRefusedRecords(): Promise<void> {
  const session = createHostHookSession("webpack");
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
    const start = () => runHostHook(session.raw.buildStart, context);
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
        const session = createHostHookSession(framework);
        try {
          const hooks: Record<string, () => void> = {};
          const names = ["done", "shutdown", "watchClose", "watchRun"];
          runHostHook(session.raw[framework], undefined, {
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
  const session = createHostHookSession("rollup");
  try {
    const meta = { ...ROLLUP_HOST_META, watchMode: false };
    let refused = 0;
    await runHostHook(session.raw.buildStart, {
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
  const session = createHostHookSession("rollup");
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
    const context = session.context({ ...ROLLUP_HOST_META, watchMode: false });
    await runHostHook(session.raw.buildStart, context);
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
                meta: { ...ROLLUP_HOST_META, watchMode: false },
              }
            : {
                getNativeBuildContext: () => ({
                  compiler: { watchMode: false },
                  framework,
                  loaderContext: { addDependency: () => undefined },
                }),
              };
        await runHostHook(raw.buildStart, context);
        for (const name of ["a.ts", "b.ts"]) {
          const result = (await runHostHook(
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
    fs.mkdirSync(path.join(project.root, "node_modules"), { recursive: true });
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
          ...(framework === "vite" ? ROLLDOWN_HOST_META : ROLLUP_HOST_META),
          watchMode: watches,
        },
      };
      const optimizeDeps: {
        rolldownOptions?: {
          plugins: { transform(source: string, file: string): unknown }[];
        };
      } = {};
      if (framework === "vite")
        await runHostHook(block.configResolved, context, {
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
        if (framework === "rollup") await runHostHook(raw.buildStart, context);
        for (const name of ["a.ts", "b.ts"])
          await deliver(name, (source, file) =>
            runHostHook(raw.transform, context, source, file),
          );
      };
      const deliverAll = async () => {
        if (framework === "vite") {
          await runHostHook(raw.buildStart, context);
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
          await runHostHook(block.buildEnd, context);
          if (watches && framework === "rollup")
            await runHostHook(block.closeWatcher, context);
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
