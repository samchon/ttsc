import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout } from "node:timers/promises";

import { runBuild } from "../../../../../packages/ttsc/src/compiler/internal/build/runBuild";
import { readProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import { resolveTsgo } from "../../../../../packages/ttsc/src/compiler/internal/resolveTsgo";
import { TtsxNodeOptions } from "../../../../../packages/ttsc/src/internal/TtsxNodeOptions";
import { prepareExecution } from "../../../../../packages/ttsc/src/launcher/internal/prepareExecution";
import { runtimeCompilerArgs } from "../../../../../packages/ttsc/src/launcher/internal/runtimeCompilerArgs";
import { SourceBuildCacheLayout } from "../../../../../packages/ttsc/src/plugin/internal/source/SourceBuildCacheLayout";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies persistent runtime builds cache projects that declare TypeScript
 * project `references`, reuse them on warm starts, and invalidate when a
 * referenced config or source changes (#2122).
 *
 * 1. Build a composite `packages/lib` project and an `apps/api` project
 *    referencing it, with `TTSC_EXPLAIN_CACHE=1`.
 * 2. Run `prepareExecution` twice on `apps/api/src/index.ts` (and `runBuild` twice
 *    on a `references`-bearing project with `forceEmitProvenance: true`): first
 *    run records a persistent build in `runtime-builds/` with one compiler
 *    process (samchon/ttsc#2203), second run reuses it with none, although a
 *    ttsx program starts it (samchon/ttsc#2201).
 * 3. Edit `packages/lib/tsconfig.json` and verify the next run invalidates and
 *    recompiles instead of serving stale output.
 * 4. Add a source that `apps/api` does not import to the referenced project and
 *    verify the next run reuses the record (samchon/ttsc#2154); then edit the
 *    declaration its import is redirected to and verify the next run
 *    recompiles.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises production prepareExecution and runBuild with real TypeScript-Go compilation, real project references and real RuntimeBuildCache persistence/replay.
 * @evidence contracts/testing.md#independent-expectations Cache records on disk, captured TTSC_EXPLAIN_CACHE outcomes (`recorded` then `reused` then `miss`), the observed starts of the compiler executable and emitted JavaScript content are checked directly.
 * @evidence contracts/testing.md#distinguishing-cases Covers cold record, warm reuse with zero source changes under a nested run's environment, invalidation when a referenced project's `tsconfig.json` or redirected declaration changes, and reuse when it gains a source this project does not import.
 * @evidence contracts/testing.md#execution-ownership Temporary workspace and cache roots live under os.tmpdir(), package links are unlinked before cleanup, and every created directory is removed in finally.
 */
export async function test_runtime_build_cache_reuses_and_invalidates_project_references(): Promise<void> {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-2122-refs-cache-")),
  );
  const cacheDir = path.join(root, "cache");
  const storeDir = path.join(
    cacheDir,
    SourceBuildCacheLayout.RUNTIME_BUILD_CACHE_DIRNAME,
  );
  const tsLink = path.join(root, "node_modules", "typescript");
  const libLink = path.join(root, "apps", "api", "node_modules", "@org", "lib");
  const originalTrace = process.env.TTSC_E2E_TRACE;
  let linked = false;
  try {
    fs.mkdirSync(path.join(root, "packages", "lib", "src"), {
      recursive: true,
    });
    fs.mkdirSync(path.join(root, "apps", "api", "src"), { recursive: true });
    fs.mkdirSync(path.dirname(tsLink), { recursive: true });
    fs.mkdirSync(path.dirname(libLink), { recursive: true });
    fs.symlinkSync(
      fs.realpathSync.native(
        path.join(TestProject.WORKSPACE_ROOT, "node_modules", "typescript"),
      ),
      tsLink,
      process.platform === "win32" ? "junction" : "dir",
    );
    fs.symlinkSync(
      path.join(root, "packages", "lib"),
      libLink,
      process.platform === "win32" ? "junction" : "dir",
    );
    linked = true;

    fs.writeFileSync(
      path.join(root, "packages", "lib", "package.json"),
      JSON.stringify({
        name: "@org/lib",
        type: "module",
        exports: {
          ".": {
            development: "./src/index.ts",
            types: "./dist/index.d.ts",
            default: "./dist/index.js",
          },
        },
      }),
    );
    const libConfigPath = path.join(root, "packages", "lib", "tsconfig.json");
    const writeLibConfig = (extra: Record<string, unknown> = {}): void => {
      fs.writeFileSync(
        libConfigPath,
        JSON.stringify({
          compilerOptions: {
            composite: true,
            declaration: true,
            noLib: true,
            target: "ES2022",
            module: "NodeNext",
            moduleResolution: "NodeNext",
            rootDir: "./src",
            outDir: "./dist",
            types: [],
            ...extra,
          },
          include: ["src/**/*.ts"],
        }),
      );
    };
    writeLibConfig();
    fs.writeFileSync(
      path.join(root, "packages", "lib", "src", "global.d.ts"),
      "interface Array<T> {}\ninterface Boolean {}\ninterface CallableFunction {}\ninterface Function {}\ninterface IArguments {}\ninterface NewableFunction {}\ninterface Number {}\ninterface Object {}\ninterface RegExp {}\ninterface String {}\n",
    );
    fs.writeFileSync(
      path.join(root, "packages", "lib", "src", "index.ts"),
      "export const version: number = 1;\n",
    );

    // Build packages/lib once so dist/index.d.ts exists for apps/api's typecheck
    const libBuilt = runBuild({
      cwd: path.join(root, "packages", "lib"),
      tsconfig: libConfigPath,
      plugins: false,
      emit: true,
      quiet: true,
    });
    assert.equal(libBuilt.status, 0, libBuilt.stderr || libBuilt.stdout);

    fs.writeFileSync(
      path.join(root, "apps", "api", "package.json"),
      JSON.stringify({
        name: "@org/api",
        type: "module",
        dependencies: { "@org/lib": "workspace:*" },
      }),
    );
    const apiConfigPath = path.join(root, "apps", "api", "tsconfig.json");
    fs.writeFileSync(
      apiConfigPath,
      JSON.stringify({
        compilerOptions: {
          noLib: true,
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          outDir: "./dist",
          types: [],
        },
        include: ["src/**/*.ts"],
        references: [{ path: "../../packages/lib" }],
      }),
    );
    fs.writeFileSync(
      path.join(root, "apps", "api", "src", "global.d.ts"),
      "interface Array<T> {}\ninterface Boolean {}\ninterface CallableFunction {}\ninterface Function {}\ninterface IArguments {}\ninterface NewableFunction {}\ninterface Number {}\ninterface Object {}\ninterface RegExp {}\ninterface String {}\n",
    );
    const apiEntry = path.join(root, "apps", "api", "src", "index.ts");
    fs.writeFileSync(
      apiEntry,
      'import { version } from "@org/lib";\nexport const out: number = version;\n',
    );

    const compiler = resolveTsgo({ cwd: path.dirname(apiConfigPath) }).binary;
    const traceDir = fs.mkdtempSync(path.join(root, "trace-"));
    process.env.TTSC_E2E_TRACE = traceDir;
    let seenLines = 0;
    // The arguments of each compiler process the last captured action started.
    let compiles: string[][] = [];
    const captureExplain = (action: () => void): Record<string, unknown>[] => {
      action();
      const lines: string[] = [];
      for (const name of fs.readdirSync(traceDir).sort()) {
        if (!name.endsWith(".jsonl")) continue;
        for (const line of fs
          .readFileSync(path.join(traceDir, name), "utf8")
          .split(/\r?\n/)) {
          if (line.trim().length !== 0) lines.push(line);
        }
      }
      const fresh = lines.slice(seenLines);
      seenLines = lines.length;
      const events: Record<string, unknown>[] = [];
      compiles = [];
      for (const line of fresh) {
        const record = JSON.parse(line) as {
          argv: string[];
          data?: Record<string, unknown>;
          event: string;
        };
        if (record.data?.phase === "runtime-build-cache")
          events.push(record.data);
        if (record.event === "process-attempt" && record.argv[0] === compiler)
          compiles.push(record.argv.slice(1));
      }
      return events;
    };

    const waitFilesystemTick = async (): Promise<void> => {
      await setTimeout(40);
    };
    await waitFilesystemTick();

    const runCachedApi = (key: string, env: NodeJS.ProcessEnv = {}) => {
      const emitDir = path.join(root, `emit-${key}`);
      fs.mkdirSync(emitDir, { recursive: true });
      const events = captureExplain(() => {
        const result = runBuild({
          cwd: path.join(root, "apps", "api"),
          tsconfig: apiConfigPath,
          plugins: false,
          emit: true,
          outDir: emitDir,
          isolateOutputsTo: emitDir,
          pinInferredRootDir: true,
          forceEmitProvenance: true,
          bundleRuntimeOutputs: true,
          runtimeCacheDir: storeDir,
          quiet: true,
          env: { ...env, TTSC_EXPLAIN_CACHE: "1" },
          passthrough: runtimeCompilerArgs(
            readProjectConfig({
              cwd: path.join(root, "apps", "api"),
              tsconfig: apiConfigPath,
            }),
          ),
        });
        assert.equal(result.status, 0, result.stderr || result.stdout);
      });
      return events;
    };

    // 1. First run: must be eligible and recorded (not refused for `references`)
    const first = runCachedApi("1");
    assert.equal(
      first.some((event) => event.outcome === "ineligible"),
      false,
      `expected project with references to be cache-eligible, got: ${JSON.stringify(first)}`,
    );
    assert.equal(
      first.some((event) => event.outcome === "recorded"),
      true,
      `expected first run to record cache entry, got: ${JSON.stringify(first)}`,
    );
    assert.equal(
      compiles.length,
      1,
      `the emitting run is the only compiler a build starts, got: ${JSON.stringify(compiles)}`,
    );

    // 2. Second run (no changes), started by a ttsx program whose environment
    // carries ttsx's preloads and compiler: must reuse the direct run's build
    const second = runCachedApi("2", {
      ...TtsxNodeOptions.give(process.env, "--require given-by-ttsx.js"),
      TTSC_TSGO_BINARY: compiler,
    });
    assert.deepEqual(compiles, [], "a stored build starts no compiler");
    assert.equal(
      second.some((event) => event.outcome === "reused"),
      true,
      `expected second run to reuse cached entry, got: ${JSON.stringify(second)}`,
    );

    // 3. Edit referenced tsconfig.json: must invalidate and re-record
    writeLibConfig({ strict: true });
    await waitFilesystemTick();
    const third = runCachedApi("3");
    assert.equal(
      third.some((event) => event.outcome === "reused"),
      false,
      `expected editing referenced tsconfig.json to invalidate cache, got: ${JSON.stringify(third)}`,
    );
    assert.equal(
      third.some((event) => event.outcome === "recorded"),
      true,
      `expected third run to re-record after referenced tsconfig change, got: ${JSON.stringify(third)}`,
    );

    // 4. A referenced project's source this project does not import is not
    // an input of its Program: the record is reused (samchon/ttsc#2154).
    fs.writeFileSync(
      path.join(root, "packages", "lib", "src", "added.ts"),
      "export const added = 2;\n",
    );
    await waitFilesystemTick();
    const fourth = runCachedApi("4");
    assert.equal(
      fourth.some((event) => event.outcome === "reused"),
      true,
      `expected an unimported referenced source to keep the record, got: ${JSON.stringify(fourth)}`,
    );
    // The declaration the reference redirects the import to is: editing it
    // must invalidate.
    fs.appendFileSync(
      path.join(root, "packages", "lib", "dist", "index.d.ts"),
      "export declare const added: number;\n",
    );
    await waitFilesystemTick();
    const edited = runCachedApi("4b");
    assert.equal(
      edited.some((event) => event.outcome === "reused"),
      false,
      `expected editing the redirected declaration to invalidate cache, got: ${JSON.stringify(edited)}`,
    );

    // 5. prepareExecution on apps/api also caches and reuses
    const prep1 = prepareExecution(apiEntry, {
      cwd: path.join(root, "apps", "api"),
      cacheDir,
      plugins: false,
      parkRuntimeBuilds: true,
    });
    fs.rmSync(prep1.cleanupDir, { recursive: true, force: true });
    const explainPrep = captureExplain(() => {
      const prep2 = prepareExecution(apiEntry, {
        cwd: path.join(root, "apps", "api"),
        cacheDir,
        plugins: false,
        parkRuntimeBuilds: true,
        env: { TTSC_EXPLAIN_CACHE: "1" },
      });
      fs.rmSync(prep2.cleanupDir, { recursive: true, force: true });
    });
    assert.equal(
      explainPrep.some((event) => event.outcome === "ineligible"),
      false,
      `expected prepareExecution with references to stay cache-eligible, got: ${JSON.stringify(explainPrep)}`,
    );
  } finally {
    if (originalTrace === undefined) delete process.env.TTSC_E2E_TRACE;
    else process.env.TTSC_E2E_TRACE = originalTrace;
    if (linked) {
      if (process.platform === "win32") {
        fs.rmdirSync(libLink);
        fs.rmdirSync(tsLink);
      } else {
        fs.unlinkSync(libLink);
        fs.unlinkSync(tsLink);
      }
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
}
