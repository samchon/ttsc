import { rspack } from "@rspack/core";
import {
  TestFailureLedger,
  TestLifetime,
  TestProject,
  TestUnpluginProject,
  TestUnpluginRuntime,
} from "@ttsc/testing";
import { type PluginBuild, context } from "esbuild";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import vm from "node:vm";
import webpack from "webpack";

import { E2eProcessTrace } from "../../../utils/src/E2eProcessTrace";
import { OwnedE2eEntry } from "../batch/OwnedE2eEntry";
import { test_bun_native_host_owns_build_and_runtime_sessions } from "../features/unplugin/native-plugins/adapters/test_bun_native_host_owns_build_and_runtime_sessions";
import { test_rollup_build_given_a_cache_rebuilds_through_a_type_only_edge } from "../features/unplugin/native-plugins/adapters/test_rollup_build_given_a_cache_rebuilds_through_a_type_only_edge";
import { test_turbopack_loader_proves_its_own_records_under_a_session } from "../features/unplugin/native-plugins/adapters/test_turbopack_loader_proves_its_own_records_under_a_session";
import { test_vite_serve_retransforms_the_importer_when_a_superseding_candidate_appears } from "../features/unplugin/native-plugins/adapters/test_vite_serve_retransforms_the_importer_when_a_superseding_candidate_appears";
import { case_vite_optimizer_discovers_transform_imports } from "../features/unplugin/scenes/case_vite_optimizer_discovers_transform_imports";
import { test_transform_session_store_outlives_its_process } from "../features/unplugin/transform/test_transform_session_store_outlives_its_process";
import { MYTYPE_V2 } from "../internal/unplugin/internal/adapter-webpack/MYTYPE_V2";
import { createTypeEdgeProject } from "../internal/unplugin/internal/adapter-webpack/createTypeEdgeProject";
import { programRuns } from "../internal/unplugin/internal/real-native-envelope/programRuns";

interface IInstalledTarget {
  project: string;
  version: string;
  retain(reason: string): void;
}

/**
 * Verifies built unplugin entries against their real hosts and native producer.
 *
 * 1. Deliver original and edited source through one native envelope cache.
 * 2. Rebuild esbuild and the retained webpack/Rspack pair through a type edit.
 * 3. Run focused Rollup, Vite, Bun, Turbopack and cross-process boundaries.
 *
 * @evidence contracts/testing.md#behavioral-verification The built API receives graph and source output from the native 7.1 host. Its isolated process inherits the verified installed compiler and requires an explicit 7.1-only option. Actual esbuild, webpack and Rspack bundle output is executed and the fixture producer independently records invocation counts.
 * @evidence contracts/testing.md#independent-expectations Authored declaration text and source labels supply expected outputs. The native linked contributor and protocol fixture each append one byte for their own invocation, independently of the returned bytes and host cache state.
 * @evidence contracts/testing.md#distinguishing-cases Native sibling reuse and edited text, esbuild context failure, repair and disposal, paired bundler cache sharing and stale type-only input, Vite HTTP and both optimizers, Rollup retained cache, and separate Bun build, preload, Turbopack record proof and session-store process lifetimes.
 * @evidence contracts/testing.md#execution-ownership The candidate test runner supplies an awaited receipt callback for each named operation. Each call owns an actual host lifetime or session; independent operations continue when another fails.
 * @evidence contracts/e2e.md#necessary-boundary Compiled adapter exports, host rebuild and dispose callbacks, actual bundle evaluation, and native envelope and process receipts observe connections that direct policy tests omit.
 * @evidence contracts/e2e.md#shared-execution Webpack and Rspack keep one shared compatible generation per input state. Esbuild retains a single context, and other host callbacks reuse their own fixture and immutable native build artifacts.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Each host family owns its fixture and mutable input. Esbuild and both webpack-family owners attempt actual close after success or failure. The installed envelope borrows one leaf and the shared plugin cache until its native process owner proves retirement or explicitly retains both roots.
 * @evidence contracts/e2e.md#preserved-coverage These named witnesses cover each listed host connection during rehearsal. The migration record names portable owners and legacy cases still awaiting an equivalent candidate assertion.
 */
export async function unpluginBoundaries(
  run: (id: string, operation: () => Promise<void>) => Promise<void>,
  target: IInstalledTarget,
): Promise<void> {
  const cases = [
    ["unplugin.native-envelope", () => assertInstalledNativeEnvelope(target)],
    ["unplugin.esbuild-context", assertEsbuildContext],
    ["unplugin.webpack-rspack", assertWebpackFamily],
    [
      "unplugin.rollup-cache",
      test_rollup_build_given_a_cache_rebuilds_through_a_type_only_edge,
    ],
    [
      "unplugin.vite-serve",
      test_vite_serve_retransforms_the_importer_when_a_superseding_candidate_appears,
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
    [
      "unplugin.turbopack-worker",
      test_turbopack_loader_proves_its_own_records_under_a_session,
    ],
    [
      "unplugin.process-session",
      test_transform_session_store_outlives_its_process,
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

async function assertInstalledNativeEnvelope(
  target: IInstalledTarget,
): Promise<void> {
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
  TestUnpluginProject.ensureSharedCacheDir();
  const result = await OwnedE2eEntry.run({
    cwd: target.project,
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
          buildHost((complete) => webpackOwner.run(complete)),
          buildHost((complete) => second.run(complete)),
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
      () => closeHost((complete) => webpackOwner.close(complete)),
      async () => {
        const second = rspackOwner;
        if (second !== undefined)
          await closeHost((complete) => second.close(complete));
      },
    ],
    "webpack/Rspack builds and closes failed",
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
  start: (
    complete: (
      error: Error | null | undefined,
      stats?: { hasErrors(): boolean; toString(): string },
    ) => void,
  ) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    start((error, stats) => {
      if (error) reject(error);
      else if (stats === undefined)
        reject(new Error("bundler returned no stats"));
      else if (stats.hasErrors()) reject(new Error(stats.toString()));
      else resolve();
    });
  });
}

function closeHost(
  close: (complete: (error?: Error | null) => void) => void,
): Promise<void> {
  return new Promise((resolve, reject) =>
    close((error) => (error ? reject(error) : resolve())),
  );
}
