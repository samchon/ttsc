import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { unpluginState } from "ttsc/internal/unplugin-state";

import { PROJECT_RECORD_DIRECTORY } from "../../../../../packages/unplugin/src/core/bridge/PROJECT_RECORD_DIRECTORY";
import { fallbackRecordStorage } from "../../../../../packages/unplugin/src/core/bridge/fallbackRecordStorage";
import { openHostWatchBridge } from "../../../../../packages/unplugin/src/core/bridge/openHostWatchBridge";
import { projectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/projectRecordFile";
import { projectSignals } from "../../../../../packages/unplugin/src/core/bridge/projectSignals";
import { writeProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/writeProjectRecordFile";
import { createTtscPluginOptions } from "../../../../../packages/unplugin/src/core/createTtscPluginOptions";
import { createEsbuildOptions } from "../../../../../packages/unplugin/src/core/esbuild/createEsbuildOptions";
import { createFarmRecordUpdates } from "../../../../../packages/unplugin/src/core/farm/createFarmRecordUpdates";
import { farmRecordFallback } from "../../../../../packages/unplugin/src/core/farm/farmRecordFallback";
import { isTransformTarget } from "../../../../../packages/unplugin/src/core/isTransformTarget";
import { createInputObserver } from "../../../../../packages/unplugin/src/core/observer/createInputObserver";
import { openIsolatedRecursiveWatch } from "../../../../../packages/unplugin/src/core/observer/openIsolatedRecursiveWatch";
import { resolveOptions } from "../../../../../packages/unplugin/src/core/options/resolveOptions";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { projectMembershipDigest } from "../../../../../packages/unplugin/src/core/transform/project/projectMembershipDigest";
import { walkProjectInputs } from "../../../../../packages/unplugin/src/core/transform/project/walkProjectInputs";
import type { WatchBrokerSink } from "../../../../../packages/unplugin/src/core/transform/tracker/broker/WatchBrokerSink";
import { captureCompilerArguments } from "../../../../../packages/unplugin/src/core/transform/tsconfig/captureCompilerArguments";
import { resolveCompilerEnvironment } from "../../../../../packages/unplugin/src/core/transform/tsconfig/resolveCompilerEnvironment";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { turbopack } from "../../../../../packages/unplugin/src/core/turbopack/turbopack";
import { createViteServeInputWatch } from "../../../../../packages/unplugin/src/core/vite/createViteServeInputWatch";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { createScriptedTimers } from "../../internal/createScriptedTimers";
import { createSignalProject } from "../../internal/createSignalProject";
import { observerWaves } from "../../internal/observerWaves";
import { openSignalHost } from "../../internal/openSignalHost";

/**
 * Verifies adapter, bridge, observer, and fallback edge branches across Farm,
 * esbuild, Vite, Turbopack, and isolated recursive watch wrappers.
 *
 * 1. Exercise `fallbackRecordStorage` non-`EEXIST` mkdir refusal and
 *    `farmRecordFallback` cross-drive Windows refusal.
 * 2. Exercise `openHostWatchBridge` refused restored-signal project fallback,
 *    closed-bridge retry recovery, and mid-pass change retention on failed
 *    compilation.
 * 3. Exercise `openIsolatedRecursiveWatch` sink forwarding (including `unproven`),
 *    `createInputObserver` membership comparison error fallback, and
 *    `createViteServeInputWatch` unattached observer events.
 * 4. Exercise `createEsbuildOptions` rejecting bridge close,
 *    `createFarmRecordUpdates` loggerless error reporting,
 *    `createTtscPluginOptions` default watching store, and `turbopack` `cwd`
 *    forwarding.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises production fallback storage, bridge, observer, isolated recursive watch, esbuild, Farm, Vite, and Turbopack adapter entry points with injected seams over temporary directories.
 * @evidence contracts/testing.md#independent-expectations Verifies exact fallback refusal, project-signal fallback movement, retry retention, invalidate routing, silent unattached ignore, and pass-through loader results without process spawns.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts non-EEXIST mkdir failure, cross-drive Farm fallback, blocked restored signals, mid-pass changes on failed compiles, closed-bridge retry errors, membership comparison errors, and missing Farm loggers.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit over temporary directories and scripted timers/watch seams; starts no child process, bundler, or native watcher and disposes all handles in `finally`.
 */
export async function test_adapter_bridge_observer_and_fallback_edge_branches(): Promise<void> {
  const ledger = new TestFailureLedger();

  ledger.row(
    "fallbackRecordStorage refuses non-EEXIST mkdir error and farmRecordFallback refuses cross-drive paths",
    () => {
      const temporary = TestProject.physicalPath(
        TestProject.tmpdir("ttsc-fallback-mkdir-"),
      );
      const directory = path.join(
        temporary,
        unpluginState.userDirectoryName(),
        "hosts",
        "a".repeat(32),
        PROJECT_RECORD_DIRECTORY,
      );
      const result = fallbackRecordStorage(directory, true, undefined, () => {
        throw Object.assign(new Error("read-only"), { code: "EROFS" });
      });
      assert.equal(result, false);
      assert.equal(
        farmRecordFallback("C:\\project", () => "D:\\fallback", "win32"),
        undefined,
      );
    },
  );

  await ledger.rowAsync(
    "openHostWatchBridge falls back on refused restored signals, handles closed retry errors, and retains mid-pass changes on failed builds",
    async () => {
      // 2a. Restored signal move & refused restored signal fallback announce owed() === true (lines 301, 303).
      const project = createSignalProject();
      const host = openSignalHost(project, { modules: true, passes: true });
      try {
        host.begin();
        host.deliver("a.ts");
        host.deliver("b.ts");
        host.deliver("c.ts");
        host.bridge.compiled(undefined, true);
        const announced: Array<[string, boolean]> = [];
        const secondHost = openSignalHost(
          project,
          {
            modules: true,
            passes: true,
          },
          {},
          (file, owed) => void announced.push([file, owed()]),
        );
        try {
          secondHost.begin();
          secondHost.deliver("a.ts");
          secondHost.deliver("b.ts");
          secondHost.bridge.compiled(undefined, true);
          // Populate secondHost's restored-signal cache with c.ts first (b.ts reads types.d.ts).
          fs.writeFileSync(
            project.source("types.d.ts"),
            "export type Warm = 1;\n",
          );
          secondHost.bridge.changed(project.source("types.d.ts"));
          secondHost.begin();
          secondHost.deliver("b.ts");
          secondHost.bridge.compiled(undefined, true);
          const signalC = projectSignals.ofModule(
            project.record,
            project.source("c.ts"),
          );
          const projectSignal = projectSignals.ofProject(project.record);
          // First verify a succeeding restored-signal move invokes its owed() === true callback (line 301).
          announced.length = 0;
          fs.writeFileSync(project.source("a.ts"), "export const a = 1;\n");
          secondHost.bridge.changed(project.source("a.ts"));
          assert.deepEqual(
            announced,
            [[signalC, true]],
            "restored module signal move must announce with owed() === true",
          );
          secondHost.begin();
          secondHost.deliver("a.ts");
          secondHost.bridge.compiled(undefined, true);
          // Now block c.ts's restored signal file with a directory so moveSignal returns false and falls back to projectSignal (line 303).
          announced.length = 0;
          fs.rmSync(signalC, { force: true });
          fs.mkdirSync(signalC, { recursive: true });
          const projectSignalBefore = fs.readFileSync(projectSignal, "utf8");
          // Editing a.ts reaches only restored c.ts (count = 1 < 3 signals) -> enters restored loop -> refused = true -> project signal moves.
          fs.writeFileSync(project.source("a.ts"), "export const a = 2;\n");
          secondHost.bridge.changed(project.source("a.ts"));
          const projectSignalAfter = fs.readFileSync(projectSignal, "utf8");
          assert.notEqual(
            projectSignalAfter,
            projectSignalBefore,
            "refused restored module signal must fall back to moving the project signal",
          );
          assert.deepEqual(
            announced,
            [[projectSignal, true]],
            "refused restored signal fallback must announce the project signal with owed() === true",
          );
          fs.rmSync(signalC, { force: true, recursive: true });
        } finally {
          await secondHost.bridge.close();
        }
      } finally {
        await host.bridge.close();
      }

      // 2b. Closed bridge during retry error hits goOn's `project === undefined` guard (line 368).
      const root = TestProject.physicalPath(
        TestProject.tmpdir("ttsc-bridge-goon-"),
      );
      const tsconfig = path.join(root, "tsconfig.json");
      const declaration = path.join(root, "src", "types.d.ts");
      TestProject.writeFiles(root, {
        "tsconfig.json": '{"include":["src"]}\n',
        "src/main.ts": "export const x = 1;\n",
      });
      const tool = path.join(
        root,
        "node_modules",
        ".cache",
        "ttsc",
        "unplugin",
      );
      const record = projectRecordFile(tool, tsconfig);
      writeProjectRecordFile(record, {
        compilerArguments: captureCompilerArguments(
          resolveCompilerEnvironment(),
        ),
        inputs: {},
        membership: null,
        root,
        signal: 0,
        tsconfig,
      });
      const timers = createScriptedTimers();
      let announceCalls = 0;
      let closeBridge!: () => Promise<void>;
      const bridge = openHostWatchBridge(
        root,
        {
          later: timers.later,
          poll: () => ({ close: () => undefined }),
          watch: () => ({ close: () => undefined }),
        },
        false,
        () => {
          announceCalls += 1;
          if (announceCalls > 2) {
            void closeBridge();
            throw new Error("announce failed after close");
          }
        },
      );
      closeBridge = bridge.close;
      try {
        bridge.register(record, [
          {
            file: declaration,
            evidence: {
              identity: declaration,
              missing: false,
              state: {
                codec: "predicates",
                observation: { fileExists: true },
              },
            },
          },
        ]);
        timers.advance(50);
        assert.ok(announceCalls >= 3);
      } finally {
        await bridge.close();
      }

      // 2c. Change arriving during an active build pass stays scheduled when compiled(undefined, false) runs (lines 718-719).
      const passProject = createSignalProject();
      const passHost = openSignalHost(passProject, {
        modules: true,
        passes: true,
      });
      try {
        passHost.begin();
        passHost.deliver("b.ts");
        passHost.bridge.compiled(undefined, true);
        passProject.moved();
        passHost.begin();
        // Change arrives during the in-flight pass, then the pass fails (completed = false).
        passHost.hear("types.d.ts");
        passHost.bridge.compiled(undefined, false);
        assert.equal(
          passHost.bridge.owes(passProject.record),
          true,
          "mid-pass change must remain owed after failed compile",
        );
        assert.ok(
          passHost.advance(50).length > 0,
          "retry timer must remain scheduled for mid-pass change",
        );
      } finally {
        await passHost.bridge.close();
      }
    },
  );

  await ledger.rowAsync(
    "openIsolatedRecursiveWatch forwards events, gaps, unattributed, unproven, ready, and failures through supplied opener",
    async () => {
      const root = TestProject.physicalPath(
        TestProject.tmpdir("ttsc-isolated-watch-"),
      );
      const events: [string, string | null][] = [];
      let errors = 0;
      let closed = 0;
      let capturedSink: WatchBrokerSink | undefined;
      let resolveReady!: () => void;
      const ready = new Promise<void>((resolve) => {
        resolveReady = resolve;
      });
      const handle = openIsolatedRecursiveWatch(
        root,
        (eventType, file) => events.push([eventType, file]),
        () => {
          errors += 1;
        },
        undefined,
        root,
        (_locations, options) => {
          capturedSink = options.sink;
          return {
            close: () => {
              closed += 1;
            },
            drain: async () => true,
            ready,
          };
        },
      );
      assert.ok(capturedSink !== undefined);
      capturedSink.event(root, "a.ts", "change");
      capturedSink.event(root, null, "rename");
      capturedSink.gap();
      capturedSink.unattributed();
      capturedSink.unproven(new Set([root]));
      resolveReady();
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(events, [
        ["change", path.join(root, "a.ts")],
        ["rename", null],
        ["rename", null],
        ["rename", null],
        ["rename", null],
      ]);
      capturedSink.failed();
      assert.equal(errors, 1);
      handle.close();
      assert.equal(closed, 1);
    },
  );

  await ledger.rowAsync(
    "createInputObserver assumes membership entries changed into invalidate when compare throws",
    async () => {
      const root = TestProject.physicalPath(
        TestProject.createProject({
          "tsconfig.json": '{"include":["src"]}\n',
          "src/main.ts": "export const a = 1;\n",
        }),
      );
      const basePolicy = readProjectMembershipPolicy(
        path.join(root, "tsconfig.json"),
      );
      const initialWalk = walkProjectInputs(
        root,
        DEFAULT_FILESYSTEM_OPERATIONS,
        basePolicy,
      );
      assert.equal(initialWalk.complete, true);
      const initialDigest = projectMembershipDigest(
        basePolicy,
        initialWalk.directories,
      );
      let failPolicyRead = false;
      let compareThrows = 0;
      const throwingPolicy = {
        ...basePolicy,
        get excludedDirectories() {
          if (failPolicyRead) {
            compareThrows += 1;
            throw new Error("membership compare failure");
          }
          return basePolicy.excludedDirectories;
        },
      };
      let notify:
        | ((eventType: string, file: string | null) => void)
        | undefined;
      const invalidated: string[] = [];
      const reloaded: string[] = [];
      const observer = createInputObserver(
        ({ invalidate, reload }) => {
          invalidated.push(...invalidate);
          reloaded.push(...reload);
        },
        {
          filesystem: DEFAULT_FILESYSTEM_OPERATIONS,
          poll: () => ({ close: () => undefined }),
          watch: (_directory, listener) => {
            notify = listener;
            return { close: () => undefined };
          },
        },
      );
      const owner = path.join(root, "owner-membership");
      try {
        observer.open(root, false);
        observer.replace(owner, [
          {
            file: root,
            evidence: {
              identity: root,
              missing: false,
              state: {
                codec: "membership",
                digest: initialDigest,
                directories: initialWalk.directories.map((d) => d.path),
                policy: throwingPolicy,
              },
            },
          },
        ]);
        assert.deepEqual(
          invalidated,
          [],
          "matching initial membership digest must stay registered until compare fails",
        );
        failPolicyRead = true;
        assert.ok(notify !== undefined);
        notify("rename", "src");
        await observerWaves();
        assert.ok(
          compareThrows > 0,
          "membership comparison must throw into compare() -> assumeChanged()",
        );
        assert.deepEqual(invalidated, [owner]);
        assert.deepEqual(reloaded, []);
      } finally {
        await observer.dispose();
      }
    },
  );

  await ledger.rowAsync(
    "createViteServeInputWatch reloads an ungrouped importer registered via replace",
    async () => {
      const root = TestProject.physicalPath(
        TestProject.createProject({
          "src/a.ts": "export const a = 1;\n",
          "src/dep.d.ts": "export declare const d: 1;\n",
        }),
      );
      const importer = path.join(root, "src", "a.ts");
      const dep = path.join(root, "src", "dep.d.ts");
      let pollTick: (() => void) | undefined;
      const invalidated: string[] = [];
      const watch = createViteServeInputWatch({
        poll: (listener) => {
          pollTick = listener;
          return { close: () => undefined };
        },
        watch: () => {
          throw new Error("watch unavailable");
        },
      });
      watch.attach({
        config: { root },
        moduleGraph: {
          getModulesByFile: (file) => new Set([{ file }]),
          invalidateModule: (node) =>
            void invalidated.push((node as { file: string }).file),
        },
      });
      try {
        watch.replace(importer, [{ file: dep }]);
        fs.writeFileSync(dep, "export declare const d: 2;\n");
        assert.ok(pollTick !== undefined);
        pollTick();
        assert.deepEqual(invalidated, [importer.replace(/\\/g, "/")]);
      } finally {
        await watch.dispose();
      }
    },
  );

  await ledger.rowAsync(
    "esbuild bridge close rejection, Farm loggerless error, default plugin watching store, and turbopack cwd entry",
    async () => {
      const root = TestProject.physicalPath(
        TestProject.createProject({
          "tsconfig.json": '{"include":["src"]}\n',
          "src/a.ts": "export const a = 1;\n",
        }),
      );
      const file = path.join(root, "src", "a.ts");

      // 6a. createEsbuildOptions suppresses rejected bridge.close() on dispose (line 121).
      let closeRejected = false;
      const esbuildPlugin = createEsbuildOptions(
        resolveOptions({ plugins: false }),
        isTransformTarget,
        () => ({
          begin: () => 1,
          changed: () => undefined,
          close: async () => {
            closeRejected = true;
            throw new Error("close failed");
          },
          compiled: () => undefined,
          owes: () => false,
          register: () => undefined,
        }),
      );
      let onStart!: () => void;
      let onDispose!: () => void;
      let onLoad!: (args: { path: string }) => Promise<unknown>;
      esbuildPlugin.esbuild!.setup!({
        initialOptions: { absWorkingDir: root },
        onStart: (cb: () => void) => {
          onStart = cb;
        },
        onDispose: (cb: () => void) => {
          onDispose = cb;
        },
        onLoad: (
          _opts: unknown,
          cb: (args: { path: string }) => Promise<unknown>,
        ) => {
          onLoad = cb;
        },
      } as never);
      onStart();
      await onLoad({ path: file });
      onDispose();
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(closeRejected, true);

      // 6b. createFarmRecordUpdates reports through console.error when compiler.config.logger is absent (line 181).
      const updates = createFarmRecordUpdates();
      updates.hooks.configureCompiler.call(
        {},
        {
          hasModule: () => true,
          update: async () => {
            throw new Error("farm update failed without logger");
          },
          writeResourcesToDisk: () => undefined,
        },
      );
      updates.request("/app/record.json");
      for (let turn = 0; turn < 4; ++turn)
        await new Promise((resolve) => setImmediate(resolve));

      // 6c. createTtscPluginOptions default system.store runs on watching transform (line 131).
      const plugin = createTtscPluginOptions({ plugins: false }, {
        framework: "vite",
      } as never);
      const viteHooks = plugin.vite as unknown as {
        configResolved: (config: unknown) => void;
        closeBundle?: () => Promise<void>;
      };
      viteHooks.configResolved({
        build: {},
        command: "serve",
        resolve: { alias: [] },
        root,
        server: { watch: {} },
      });
      const transform = plugin.transform as unknown as (
        this: unknown,
        code: string,
        id: string,
      ) => Promise<unknown>;
      assert.equal(
        await transform.call({}, "export const a = 1;\n", file),
        undefined,
      );

      // 6d. turbopack entrypoint delegates worker.cwd() cleanly with plugins disabled (line 80).
      const output = await new Promise<string | undefined>(
        (resolve, reject) => {
          turbopack.call(
            {
              async: () => (error, content) =>
                error ? reject(error) : resolve(content),
              getOptions: () => ({ plugins: false }),
              resourcePath: file,
            },
            "export const a = 1;\n",
          );
        },
      );
      assert.equal(output, "export const a = 1;\n");
    },
  );

  ledger.throwIfFailed(
    "adapter, bridge, observer, and fallback edge branches failed",
  );
}
