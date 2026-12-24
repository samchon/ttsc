import { rspack } from "@rspack/core";
import {
  TestFailureLedger,
  TestLifetime,
  TestProject,
  TestUnpluginProject,
  TestUnpluginRuntime,
} from "@ttsc/testing";
import { type PluginBuild, build, context } from "esbuild";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import vm from "node:vm";
import webpack from "webpack";

import { E2eProcessTrace } from "../../../utils/src/E2eProcessTrace";
import { BatchWorkspace } from "../batch/BatchWorkspace";
import { OwnedE2eEntry } from "../batch/OwnedE2eEntry";
import { bundlerCacheCorpus } from "../batch/bundlerCacheCorpus";
import { viteServeCorpus } from "../batch/viteServeCorpus";
import { test_bun_adapter_forwards_bundler_build_start } from "../features/unplugin/native-plugins/adapters/test_bun_adapter_forwards_bundler_build_start";
import { test_bun_filter_runs_under_real_bun } from "../features/unplugin/native-plugins/adapters/test_bun_filter_runs_under_real_bun";
import { test_bun_native_host_owns_build_and_runtime_sessions } from "../features/unplugin/native-plugins/adapters/test_bun_native_host_owns_build_and_runtime_sessions";
import { test_bun_register_explicit_options_are_not_shadowed_in_same_runtime_order } from "../features/unplugin/native-plugins/adapters/test_bun_register_explicit_options_are_not_shadowed_in_same_runtime_order";
import { test_bun_register_preload_only_registers_a_single_default_plugin } from "../features/unplugin/native-plugins/adapters/test_bun_register_preload_only_registers_a_single_default_plugin";
import { test_bun_runtime_does_not_rehash_the_project_per_module } from "../features/unplugin/native-plugins/adapters/test_bun_runtime_does_not_rehash_the_project_per_module";
import { test_rollup_build_given_a_cache_rebuilds_through_a_type_only_edge } from "../features/unplugin/native-plugins/adapters/test_rollup_build_given_a_cache_rebuilds_through_a_type_only_edge";
import { test_rollup_keeps_its_generation_across_sessions } from "../features/unplugin/native-plugins/adapters/test_rollup_keeps_its_generation_across_sessions";
import { test_turbopack_loader_keeps_its_worker_through_a_failed_compile } from "../features/unplugin/native-plugins/adapters/test_turbopack_loader_keeps_its_worker_through_a_failed_compile";
import { test_turbopack_loader_passes_through_an_out_of_program_module } from "../features/unplugin/native-plugins/adapters/test_turbopack_loader_passes_through_an_out_of_program_module";
import { test_turbopack_loader_proves_its_own_records_under_a_session } from "../features/unplugin/native-plugins/adapters/test_turbopack_loader_proves_its_own_records_under_a_session";
import { test_vite_build_serves_wrapper_queries_from_the_host } from "../features/unplugin/native-plugins/adapters/test_vite_build_serves_wrapper_queries_from_the_host";
import { test_real_native_envelope_shared_corpus } from "../features/unplugin/native-plugins/envelope/test_real_native_envelope_shared_corpus";
import { test_transformttsc_a_new_process_witnesses_the_dependencies_its_record_names } from "../features/unplugin/native-plugins/transform/test_transformttsc_a_new_process_witnesses_the_dependencies_its_record_names";
import { test_transformttsc_compile_leaves_the_event_loop_and_environment_free } from "../features/unplugin/native-plugins/transform/test_transformttsc_compile_leaves_the_event_loop_and_environment_free";
import { test_transformttsc_compile_snapshot_race_cannot_authorize_stale_output } from "../features/unplugin/native-plugins/transform/test_transformttsc_compile_snapshot_race_cannot_authorize_stale_output";
import { test_transformttsc_pooled_workers_adopt_a_compile_from_before_a_restart } from "../features/unplugin/native-plugins/transform/test_transformttsc_pooled_workers_adopt_a_compile_from_before_a_restart";
import { test_transformttsc_pooled_workers_recover_from_a_dead_compiler } from "../features/unplugin/native-plugins/transform/test_transformttsc_pooled_workers_recover_from_a_dead_compiler";
import { test_transformttsc_recompiles_after_its_plugin_source_is_edited } from "../features/unplugin/native-plugins/transform/test_transformttsc_recompiles_after_its_plugin_source_is_edited";
import { case_explicit_precompilation_overlaps_project_gates } from "../features/unplugin/scenes/case_explicit_precompilation_overlaps_project_gates";
import { case_unproven_plugin_source_is_rejected_after_native_preparation } from "../features/unplugin/scenes/case_unproven_plugin_source_is_rejected_after_native_preparation";
import { case_vite_optimizer_discovers_transform_imports } from "../features/unplugin/scenes/case_vite_optimizer_discovers_transform_imports";
import { test_transform_session_store_outlives_its_process } from "../features/unplugin/transform/test_transform_session_store_outlives_its_process";
import { enterScenarioTemporaryParent } from "../internal/enterScenarioTemporaryParent";
import { MYTYPE_V2 } from "../internal/unplugin/internal/adapter-webpack/MYTYPE_V2";
import { createTypeEdgeProject } from "../internal/unplugin/internal/adapter-webpack/createTypeEdgeProject";
import { programRuns } from "../internal/unplugin/internal/real-native-envelope/programRuns";
import { originalPositionFor } from "../internal/unplugin/internal/source-map/originalPositionFor";
import { positionOf } from "../internal/unplugin/internal/source-map/positionOf";
import { case_vite_build_record_recovery } from "./case_vite_build_record_recovery";
import { case_vite_native_paths } from "./case_vite_native_paths";

interface IInstalledTarget {
  project: string;
  version: string;
  retain(reason: string): void;
}

/**
 * Verifies built unplugin entries against their real hosts and native producer.
 *
 * 1. Deliver original and edited source through one native envelope cache.
 * 2. Observe host rebuilds, cache restoration and authored map delivery.
 * 3. Run focused Rollup, Vite, Bun, Turbopack and cross-process boundaries.
 * 4. Run native transform generation and shared compile scenarios.
 *
 * @evidence contracts/testing.md#behavioral-verification The built API receives graph and source output from the native 7.1 host. Its isolated process inherits the verified installed compiler and requires an explicit 7.1-only option. Actual esbuild, webpack and Rspack bundle output is executed and the fixture producer independently records invocation counts. Webpack and Rspack also share one real Program that reports the ordered inline entries and linked configuration paths.
 * @evidence contracts/testing.md#independent-expectations Authored declaration text and source labels supply expected outputs. The native linked contributor and protocol fixture each append one byte for their own invocation, independently of the returned bytes and host cache state. The authored prefix and the inline override differ, and the physical banner file fixes the expected config and configFile values.
 * @evidence contracts/testing.md#distinguishing-cases Native sibling reuse and edited text, esbuild context failure and one-shot disposal, authored coordinates in three hosts, paired bundler sharing, webpack watch and disk cache, Vite watching, restart, watcherless startup, wrapper queries and both optimizers, Rollup cache and generation reuse across sessions, plus Bun build, preload, filter, dual-condition registration and lifecycle hooks, Turbopack records, failure delivery and out-of-program pass-through, explicit precompilation overlap, unproven plugin-source preparation refusal, the shared real-native envelope corpus and session-store lifetimes. Native generation covers a lasting edit during capture, a plugin source edit and a responsive event loop during a held compile; shared compiles cover adoption across a restart, recovery from a dead holder and record witnesses in a new process.
 * @evidence contracts/testing.md#execution-ownership The candidate test runner supplies an awaited receipt callback for each named operation. Each call owns an actual host lifetime or session; independent operations continue when another fails.
 * @evidence contracts/e2e.md#necessary-boundary Compiled adapter exports, host rebuild and dispose callbacks, actual bundle evaluation, and native envelope and process receipts observe connections that direct policy tests omit.
 * @evidence contracts/e2e.md#shared-execution Webpack and Rspack keep one compatible generation per type input state. Three map consumers share one native fixture and its compiler artifacts. Vite watches and restarts before its distinct watcherless startup. Webpack disk cache contrasts require reopened hosts with independent graph settings.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Each host family owns its fixture and mutable input. Esbuild and both webpack-family owners attempt actual close after success or failure. The linked-config fixture keeps receipts outside the project and retains its inputs on unknown closure. The envelope child reads authored fixtures from the checkout and allocates the test project under the installed compiler leaf. It retains the installation and shared plugin cache if retirement is unknown.
 * @evidence contracts/e2e.md#preserved-coverage These named witnesses cover each listed host connection. The migration records name the direct package unit or named boundary owner for every original assertion across the four CI cells.
 */
export async function unpluginBoundaries(
  run: (id: string, operation: () => Promise<void>) => Promise<void>,
  target: IInstalledTarget,
): Promise<void> {
  let compiler: ReturnType<typeof resolveInstalledUnpluginCompiler> | undefined;
  const installed = () =>
    (compiler ??= resolveInstalledUnpluginCompiler(target));
  const cases = [
    [
      "unplugin.native-envelope",
      () => assertInstalledNativeEnvelope(target, installed()),
    ],
    ["unplugin.esbuild-context", assertEsbuildContext],
    ["unplugin.webpack-rspack", assertWebpackFamily],
    ["unplugin.webpack-rspack-config", assertWebpackConfig],
    ["unplugin.source-maps", assertHostSourceMaps],
    ["unplugin.webpack-cache", () => bundlerCacheCorpus()],
    [
      "unplugin.rollup-cache",
      test_rollup_build_given_a_cache_rebuilds_through_a_type_only_edge,
    ],
    [
      "unplugin.rollup-lifecycle",
      test_rollup_keeps_its_generation_across_sessions,
    ],
    ["unplugin.vite-serve", () => viteServeCorpus()],
    ["unplugin.vite-watch-record-recovery", case_vite_build_record_recovery],
    [
      "unplugin.vite-native-paths",
      () =>
        case_vite_native_paths({
          ...installed(),
          retain: target.retain,
        }),
    ],
    [
      "unplugin.vite-wrappers",
      () => test_vite_build_serves_wrapper_queries_from_the_host(),
    ],
    [
      "unplugin.vite-optimizer",
      () => case_vite_optimizer_discovers_transform_imports(),
    ],
    [
      "unplugin.vite8-optimizer",
      () => case_vite_optimizer_discovers_transform_imports(undefined, "vite8"),
    ],
    [
      "unplugin.bun-sessions",
      test_bun_native_host_owns_build_and_runtime_sessions,
    ],
    ["unplugin.bun-filter", () => test_bun_filter_runs_under_real_bun()],
    [
      "unplugin.turbopack-worker",
      test_turbopack_loader_proves_its_own_records_under_a_session,
    ],
    [
      "unplugin.process-session",
      test_transform_session_store_outlives_its_process,
    ],
    [
      "unplugin.transform-generation",
      () =>
        inScenarioParent(async () => {
          await test_transformttsc_compile_snapshot_race_cannot_authorize_stale_output();
          await test_transformttsc_recompiles_after_its_plugin_source_is_edited();
          await test_transformttsc_compile_leaves_the_event_loop_and_environment_free();
        }),
    ],
    [
      "unplugin.shared-compile",
      () =>
        inScenarioParent(async () => {
          await test_transformttsc_pooled_workers_adopt_a_compile_from_before_a_restart();
          await test_transformttsc_pooled_workers_recover_from_a_dead_compiler();
          await test_transformttsc_a_new_process_witnesses_the_dependencies_its_record_names();
        }),
    ],
    [
      "unplugin.bun-lifecycle",
      () =>
        inScenarioParent(async () => {
          await test_bun_adapter_forwards_bundler_build_start();
          await test_bun_register_preload_only_registers_a_single_default_plugin();
          await test_bun_register_explicit_options_are_not_shadowed_in_same_runtime_order();
          await test_bun_runtime_does_not_rehash_the_project_per_module();
        }),
    ],
    [
      "unplugin.turbopack-loader",
      () =>
        inScenarioParent(async () => {
          await test_turbopack_loader_keeps_its_worker_through_a_failed_compile();
          await test_turbopack_loader_passes_through_an_out_of_program_module();
        }),
    ],
    [
      "unplugin.precompile-preparation",
      () =>
        inScenarioParent(async () => {
          await case_unproven_plugin_source_is_rejected_after_native_preparation();
          await case_explicit_precompilation_overlaps_project_gates();
        }),
    ],
    [
      "unplugin.envelope-corpus",
      () => inScenarioParent(test_real_native_envelope_shared_corpus),
    ],
  ] as const;
  const failures = new TestFailureLedger();
  for (const [id, operation] of cases)
    try {
      await run(id, operation);
    } catch (error) {
      failures.add(error);
    }
  failures.throwIfFailed("unplugin host boundaries failed");
}

/**
 * Run native transform scenarios under a private temporary parent outside the
 * checkout, and restore the inherited temporary variables afterwards.
 */
async function inScenarioParent(operation: () => Promise<void>): Promise<void> {
  const restore = enterScenarioTemporaryParent();
  try {
    await operation();
  } finally {
    restore();
  }
}

function resolveInstalledUnpluginCompiler(target: IInstalledTarget) {
  const requireFromProject = createRequire(
    path.join(target.project, "package.json"),
  );
  const manifest = fs.realpathSync.native(
    requireFromProject.resolve("@typescript/native/package.json"),
  );
  const requireFromCompiler = createRequire(manifest);
  const platform = fs.realpathSync.native(
    requireFromCompiler.resolve(
      `@typescript/typescript-${process.platform}-${process.arch}/package.json`,
    ),
  );
  const binary = path.join(
    path.dirname(platform),
    "lib",
    process.platform === "win32" ? "tsc.exe" : "tsc",
  );
  const observed = E2eProcessTrace.execFileSync(binary, ["--version"], {
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(observed.trim(), `Version ${target.version}`);
  const { resolveBinary } = requireFromProject(
    "ttsc/binary",
  ) as typeof import("ttsc/binary");
  const launcher = resolveBinary({ env: {} });
  assert.ok(launcher, "the installed SDK must select its native launcher");
  return { launcher, binary };
}

async function assertInstalledNativeEnvelope(
  target: IInstalledTarget,
  { launcher, binary }: ReturnType<typeof resolveInstalledUnpluginCompiler>,
): Promise<void> {
  TestUnpluginProject.ensureSharedCacheDir();
  const result = await OwnedE2eEntry.run({
    cwd: TestProject.WORKSPACE_ROOT,
    entry: path.join(
      import.meta.dirname,
      "../../fixtures/unplugin/installed-envelope.mts",
    ),
    execArgv: [
      "--import",
      pathToFileURL(
        path.join(
          TestProject.WORKSPACE_ROOT,
          "config/register-typescript-loader.mjs",
        ),
      ).href,
    ],
    args: [target.project],
    env: { ...process.env, TTSC_BINARY: launcher, TTSC_TSGO_BINARY: binary },
    output: "pipe",
    observeRetirement: (state) => {
      if (state === "unknown") {
        const reason = "installed unplugin envelope retirement is unknown";
        target.retain(reason);
        TestProject.retainSharedPluginCache(reason);
      }
    },
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
}

async function assertEsbuildContext(): Promise<void> {
  const fixture = cacheFixture();
  const adapter = await TestUnpluginRuntime.loadUnpluginAdapter("esbuild");
  const disposed = Promise.withResolvers<void>();
  let disposals = 0;
  const owner = await context({
    absWorkingDir: fixture.root,
    entryPoints: [fixture.entry],
    bundle: true,
    format: "iife",
    write: false,
    logLevel: "silent",
    plugins: [
      adapter(),
      {
        name: "observe-context-disposal",
        setup(host: PluginBuild) {
          host.onDispose(() => {
            disposals++;
            disposed.resolve();
          });
        },
      },
    ],
  });
  const rebuild = async (value: string): Promise<void> => {
    const result = await owner.rebuild();
    assert.equal(result.outputFiles?.length, 1);
    assertBundle(result.outputFiles![0]!.text, value);
  };
  await new TestFailureLedger().run(
    async () => {
      await rebuild("PLUGIN:EXPORT INTERFACE MYTYPE { ID: STRING }");
      assert.equal(programRuns(fixture.log), 1);
      await rebuild("PLUGIN:EXPORT INTERFACE MYTYPE { ID: STRING }");
      assert.equal(programRuns(fixture.log), 1, "unchanged context rebuild");
      fs.writeFileSync(fixture.declaration, MYTYPE_V2);
      await rebuild(
        "PLUGIN:EXPORT INTERFACE MYTYPE { ID: STRING; AGE: NUMBER }",
      );
      assert.equal(programRuns(fixture.log), 2);

      fs.unlinkSync(fixture.declaration);
      await assert.rejects(owner.rebuild(), /mytype\.ts/);
      fs.writeFileSync(
        fixture.declaration,
        "export interface MyType { id: string; active: boolean }\n",
      );
      await rebuild(
        "PLUGIN:EXPORT INTERFACE MYTYPE { ID: STRING; ACTIVE: BOOLEAN }",
      );
      assert.equal(programRuns(fixture.log), 3, "one successful repair");
    },
    [
      async () => {
        await owner.dispose();
        const lifetime = new TestLifetime({
          name: "esbuild context disposal callback",
          timeoutMs: 30_000,
        });
        try {
          await lifetime.wait(disposed.promise);
          assert.equal(disposals, 1);
        } finally {
          lifetime.finish();
        }
      },
    ],
    "esbuild rebuild and disposal failed",
  );
}

async function assertWebpackFamily(): Promise<void> {
  const fixture = cacheFixture();
  const [webpackAdapter, rspackAdapter] = await Promise.all([
    TestUnpluginRuntime.loadUnpluginAdapter("webpack"),
    TestUnpluginRuntime.loadUnpluginAdapter("rspack"),
  ]);
  const configuration = {
    context: fixture.root,
    mode: "development" as const,
    devtool: false as const,
    cache: false as const,
    entry: fixture.entry,
  };
  const webpackPath = path.join(fixture.root, "webpack-output");
  const rspackPath = path.join(fixture.root, "rspack-output");
  // Both output directories must exist before either compiler observes the root.
  fs.mkdirSync(webpackPath);
  fs.mkdirSync(rspackPath);
  const webpackOwner = webpack({
    ...configuration,
    output: { path: webpackPath, filename: "bundle.js" },
    plugins: [webpackAdapter()],
  });
  let rspackOwner: NonNullable<ReturnType<typeof rspack>> | undefined;
  await new TestFailureLedger().run(
    async () => {
      const second = rspack({
        ...configuration,
        output: { path: rspackPath, filename: "bundle.js" },
        plugins: [rspackAdapter()],
      });
      assert.ok(second);
      rspackOwner = second;
      const build = async (value: string): Promise<void> => {
        const reports = await Promise.allSettled([
          buildHost("webpack run", (complete) => webpackOwner.run(complete)),
          buildHost("Rspack run", (complete) => second.run(complete)),
        ]);
        const failures = new TestFailureLedger();
        for (const report of reports)
          if (report.status === "rejected") failures.add(report.reason);
        failures.throwIfFailed("webpack and Rspack builds failed");
        for (const directory of [webpackPath, rspackPath])
          assertBundle(
            fs.readFileSync(path.join(directory, "bundle.js"), "utf8"),
            value,
          );
      };
      await build("PLUGIN:EXPORT INTERFACE MYTYPE { ID: STRING }");
      assert.equal(
        programRuns(fixture.log),
        1,
        "both hosts share one cold generation",
      );
      fs.writeFileSync(fixture.declaration, MYTYPE_V2);
      await build("PLUGIN:EXPORT INTERFACE MYTYPE { ID: STRING; AGE: NUMBER }");
      assert.equal(
        programRuns(fixture.log),
        2,
        "both hosts share one changed generation",
      );
    },
    [
      () =>
        closeHost("webpack close", (complete) => webpackOwner.close(complete)),
      async () => {
        const second = rspackOwner;
        if (second !== undefined)
          await closeHost("Rspack close", (complete) => second.close(complete));
      },
    ],
    "webpack/Rspack builds and closes failed",
  );
}

/** Verifies the native configuration shared by webpack and Rspack. */
async function assertWebpackConfig(): Promise<void> {
  const allocation = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-webpack-rspack-config-"),
  );
  const contextReceipt = path.join(allocation, "context.jsonl");
  const configPathReceipt = path.join(allocation, "config.jsonl");
  const runLog = path.join(allocation, "program-runs");
  const probe = {
    fixtureSource: path.join(
      TestProject.WORKSPACE_ROOT,
      "packages/unplugin/test/fixtures/compile-probe-module/compile-probe",
    ),
    transform: "./compile-probe.cjs",
    contextReceipt,
  };
  const configFile = "./config/banner.config.json";
  const program = {
    ...probe,
    name: "shared-real-program-probe",
    prefix: "a:",
    suffix: ":z",
    runLog,
    config: configFile,
    configFile,
    configPathReceipt,
  };
  const otherPlugins = [
    {
      ...probe,
      name: "native-order-prefix",
      operation: "prefix",
      prefix: "a:",
    },
    {
      ...probe,
      name: "native-order-disabled",
      operation: "prefix",
      prefix: ":NO",
      enabled: false,
    },
    { ...probe, name: "native-order-identity", operation: "identity" },
    { ...probe, name: "native-order-upper", operation: "upper" },
    {
      ...probe,
      name: "native-order-suffix",
      operation: "suffix",
      suffix: ":z",
    },
    { transform: "@ttsc/banner", configFile },
  ];
  const project = TestUnpluginProject.createProject({
    temporaryParent: allocation,
    source: [
      'import data from "@data";',
      'const value = "__TTSC_NATIVE_PIPELINE__";',
      'const ordered = "__TTSC_ORDERED__:plugin";',
      "console.log(JSON.stringify({ value, ordered, number: data.number }));",
    ].join("\n"),
    plugins: [program, ...otherPlugins],
  });
  const root = TestProject.physicalPath(project);
  const modules = path.join(root, "node_modules/@ttsc");
  fs.mkdirSync(modules, { recursive: true });
  fs.symlinkSync(
    path.join(TestProject.WORKSPACE_ROOT, "packages/banner"),
    path.join(modules, "banner"),
    "junction",
  );
  const banner = "@preserve authored banner";
  TestProject.writeFiles(root, {
    "src/data.json": '{"number":42}\n',
    [configFile]: JSON.stringify({ text: banner }),
  });
  fs.copyFileSync(
    path.join(import.meta.dirname, "../../fixtures/shared/compile-probe.cjs"),
    path.join(root, "compile-probe.cjs"),
  );
  const alias = path.join(allocation, "project-alias");
  fs.symlinkSync(root, alias, "junction");
  const webpackPath = path.join(root, "webpack-output");
  const rspackPath = path.join(root, "rspack-output");
  fs.mkdirSync(webpackPath);
  fs.mkdirSync(rspackPath);
  for (const file of [runLog, contextReceipt, configPathReceipt])
    fs.writeFileSync(file, "", { flag: "wx" });
  const [webpackAdapter, rspackAdapter] = await Promise.all([
    TestUnpluginRuntime.loadUnpluginAdapter("webpack"),
    TestUnpluginRuntime.loadUnpluginAdapter("rspack"),
  ]);
  const pluginOptions = {
    project: path.join(alias, "tsconfig.json"),
    compilerOptions: {
      resolveJsonModule: true,
      esModuleInterop: true,
      paths: { "@data": ["./src/data.json"] },
      plugins: [{ ...program, prefix: "c:" }, ...otherPlugins],
    },
  };
  const options = {
    context: root,
    entry: TestUnpluginProject.mainFile(root),
    mode: "development" as const,
    devtool: false as const,
    cache: false as const,
    module: { rules: [{ test: /\.tsx?$/, type: "javascript/auto" }] },
    resolve: {
      alias: { "@data": path.join(root, "src/data.json") },
      extensions: [".ts", ".js", ".json"],
    },
  };
  const webpackOwner = webpack({
    ...options,
    plugins: [webpackAdapter(pluginOptions)],
    output: { path: webpackPath, filename: "bundle.js" },
  });
  let rspackOwner: NonNullable<ReturnType<typeof rspack>> | undefined;
  const close = async (operation: () => Promise<void>): Promise<void> => {
    try {
      await operation();
    } catch (error) {
      const reason = "Webpack-family compiler closure is unknown";
      const failures = new TestFailureLedger();
      failures.add(error);
      failures.capture(() =>
        TestProject.retainTemporaryDirectory(project, reason),
      );
      failures.capture(() => TestProject.retainSharedPluginCache(reason));
      failures.throwIfFailed(reason);
    }
  };
  await new TestFailureLedger().run(
    async () => {
      const second = rspack({
        ...options,
        plugins: [rspackAdapter(pluginOptions)],
        output: { path: rspackPath, filename: "bundle.js" },
      });
      assert.ok(second);
      rspackOwner = second;
      const builds = await Promise.allSettled([
        buildHost("webpack run", (complete) => webpackOwner.run(complete)),
        buildHost("Rspack run", (complete) => second.run(complete)),
      ]);
      const failures = new TestFailureLedger();
      for (const build of builds)
        if (build.status === "rejected") failures.add(build.reason);
      failures.throwIfFailed("webpack and Rspack linked config builds failed");
      for (const directory of [webpackPath, rspackPath]) {
        const code = fs.readFileSync(path.join(directory, "bundle.js"), "utf8");
        assertBundle(
          code,
          JSON.stringify({
            value: "__TTSC_NATIVE_PIPELINE__",
            ordered: "__TTSC_ORDERED__:plugin",
            number: 42,
          }),
        );
        assert.ok(code.includes(banner));
      }
      assert.equal(programRuns(runLog), 1);
      const context = BatchWorkspace.readContextReceipts({ contextReceipt });
      assert.equal(context.length, 5);
      BatchWorkspace.assertContextReceipts(context, "c:", "a:", false);
      BatchWorkspace.assertConfigPathReceipt(
        root,
        BatchWorkspace.readConfigPathReceipts({ configPathReceipt }),
      );
    },
    [
      () =>
        close(() =>
          closeHost("webpack close", (complete) =>
            webpackOwner.close(complete),
          ),
        ),
      async () => {
        const second = rspackOwner;
        if (second !== undefined)
          await close(() =>
            closeHost("Rspack close", (complete) => second.close(complete)),
          );
      },
    ],
    "webpack and Rspack linked config or closure failed",
  );
}

async function assertHostSourceMaps(): Promise<void> {
  const source =
    'export const value = "authored-marker";\nconsole.log(value);\n';
  const root = fs.realpathSync.native(
    TestUnpluginProject.createProject({
      source,
      plugins: [
        { transform: "@ttsc/banner", configFile: "./banner.config.json" },
      ],
    }),
  );
  const entry = TestUnpluginProject.mainFile(root);
  const modules = path.join(root, "node_modules/@ttsc");
  fs.mkdirSync(modules, { recursive: true });
  fs.symlinkSync(
    path.join(TestProject.WORKSPACE_ROOT, "packages/banner"),
    path.join(modules, "banner"),
    "junction",
  );
  const banner = "@preserve authored map boundary\nIndependent generated line";
  fs.writeFileSync(
    path.join(root, "banner.config.json"),
    JSON.stringify({ text: banner }),
  );
  const output = path.join(root, "dist");
  for (const host of ["esbuild", "webpack", "rspack"])
    fs.mkdirSync(path.join(output, host), { recursive: true });
  const check = (code: string, data: string): void => {
    assertBundle(code, "authored-marker");
    assert.match(code, /@preserve authored map boundary/);
    assert.match(code, /Independent generated line/);
    const map = JSON.parse(data) as {
      version: number;
      mappings: string;
      sources: string[];
      sourcesContent: string[];
    };
    const marker = '"authored-marker"';
    const generated = positionOf(code, marker);
    const original = originalPositionFor(map, generated.line, generated.column);
    assert.equal(map.version, 3);
    assert.ok(original);
    assert.match(original.source, /(?:^|\/)main\.ts$/);
    assert.equal(
      map.sourcesContent[map.sources.indexOf(original.source)],
      source,
    );
    assert.deepEqual(
      { line: original.line, column: original.column },
      positionOf(source, marker),
    );
    assert.ok(
      generated.line > original.line,
      "the banner shifts actual generated coordinates",
    );
  };

  const esbuildAdapter =
    await TestUnpluginRuntime.loadUnpluginAdapter("esbuild");
  const disposed = Promise.withResolvers<void>();
  let observingDisposal = false;
  let disposals = 0;
  const esbuildPath = path.join(output, "esbuild/bundle.js");
  await new TestFailureLedger().run(
    async () => {
      const result = await build({
        absWorkingDir: root,
        entryPoints: [entry],
        outfile: esbuildPath,
        bundle: true,
        format: "iife",
        legalComments: "inline",
        sourcemap: "external",
        write: false,
        logLevel: "silent",
        plugins: [
          esbuildAdapter(),
          {
            name: "observe-map-build-disposal",
            setup(host: PluginBuild) {
              host.onDispose(() => {
                disposals++;
                disposed.resolve();
              });
              observingDisposal = true;
            },
          },
        ],
      });
      assert.equal(result.outputFiles?.length, 2);
      const code = result.outputFiles?.find(
        (file) => file.path === esbuildPath,
      );
      const map = result.outputFiles?.find(
        (file) => file.path === esbuildPath + ".map",
      );
      assert.ok(code && map);
      check(code.text, map.text);
    },
    [
      async () => {
        if (!observingDisposal) return;
        const lifetime = new TestLifetime({
          name: "esbuild one-shot disposal",
          timeoutMs: 30_000,
        });
        try {
          await lifetime.wait(disposed.promise);
          assert.equal(disposals, 1);
        } finally {
          lifetime.finish();
        }
      },
    ],
    "esbuild one-shot map and disposal failed",
  );

  const [webpackAdapter, rspackAdapter] = await Promise.all([
    TestUnpluginRuntime.loadUnpluginAdapter("webpack"),
    TestUnpluginRuntime.loadUnpluginAdapter("rspack"),
  ]);
  const configuration = {
    context: root,
    entry,
    mode: "development" as const,
    devtool: "source-map" as const,
    cache: false as const,
  };
  const webpackPath = path.join(output, "webpack");
  const rspackPath = path.join(output, "rspack");
  const first = webpack({
    ...configuration,
    output: { path: webpackPath, filename: "bundle.js" },
    plugins: [webpackAdapter()],
  });
  let second: NonNullable<ReturnType<typeof rspack>> | undefined;
  await new TestFailureLedger().run(
    async () => {
      const owner = rspack({
        ...configuration,
        output: { path: rspackPath, filename: "bundle.js" },
        plugins: [rspackAdapter()],
      });
      assert.ok(owner);
      second = owner;
      const reports = await Promise.allSettled([
        buildHost("webpack run", (complete) => first.run(complete)),
        buildHost("Rspack run", (complete) => owner.run(complete)),
      ]);
      const failures = new TestFailureLedger();
      for (const report of reports)
        if (report.status === "rejected") failures.add(report.reason);
      failures.throwIfFailed("webpack and Rspack native maps failed");
      for (const directory of [webpackPath, rspackPath])
        check(
          fs.readFileSync(path.join(directory, "bundle.js"), "utf8"),
          fs.readFileSync(path.join(directory, "bundle.js.map"), "utf8"),
        );
    },
    [
      () => closeHost("webpack close", (complete) => first.close(complete)),
      async () => {
        const owner = second;
        if (owner)
          await closeHost("Rspack close", (complete) => owner.close(complete));
      },
    ],
    "webpack/Rspack map and closure failed",
  );
}

function cacheFixture(): {
  root: string;
  log: string;
  entry: string;
  declaration: string;
} {
  const log = path.join(
    TestProject.tmpdir("ttsc-adapter-receipts-"),
    "program.bin",
  );
  const root = createTypeEdgeProject(true, false, log);
  return {
    root,
    log,
    entry: TestUnpluginProject.mainFile(root),
    declaration: path.join(root, "src/mytype.ts"),
  };
}

function assertBundle(code: string, value: string): void {
  const observed: string[] = [];
  vm.runInNewContext(
    code,
    { console: { log: (output: string) => observed.push(output) } },
    { timeout: 5_000 },
  );
  assert.deepEqual(observed, [value]);
}

function buildHost(
  what: string,
  start: (
    complete: (
      error: Error | null | undefined,
      stats?: { hasErrors(): boolean; toString(): string },
    ) => void,
  ) => void,
): Promise<void> {
  return settleHost(what, (resolve, reject) =>
    start((error, stats) => {
      if (error) reject(error);
      else if (stats === undefined)
        reject(new Error("bundler returned no stats"));
      else if (stats.hasErrors()) reject(new Error(stats.toString()));
      else resolve();
    }),
  );
}

function closeHost(
  what: string,
  close: (complete: (error?: Error | null) => void) => void,
): Promise<void> {
  return settleHost(what, (resolve, reject) =>
    close((error) => (error ? reject(error) : resolve())),
  );
}

/**
 * Await one host callback within a bound.
 *
 * A host that never calls back fails with its name instead of holding the
 * boundary until the job timeout. Expiry only rejects; the caller's close step
 * still decides the host's release.
 */
function settleHost(
  what: string,
  start: (resolve: () => void, reject: (error: unknown) => void) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () =>
        reject(new Error(`${what} did not call back in ${HOST_TIMEOUT} ms`)),
      HOST_TIMEOUT,
    );
    const settle =
      <T>(next: (value: T) => void) =>
      (value: T) => {
        clearTimeout(timer);
        next(value);
      };
    try {
      start(settle(resolve), settle(reject));
    } catch (error) {
      settle(reject)(error);
    }
  });
}

/**
 * A first build may compile native plugins from a cold Go cache; a linked host
 * with six contributors took twelve minutes on a loaded host. Thirty minutes
 * still fails long before the job timeout.
 */
const HOST_TIMEOUT = 1_800_000;
