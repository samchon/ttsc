import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout } from "node:timers/promises";

import { runBuild } from "../../../../../packages/ttsc/src/compiler/internal/build/runBuild";
import { RuntimeDependencyPrebuild } from "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeDependencyPrebuild";
import { SourceBuildCacheLayout } from "../../../../../packages/ttsc/src/plugin/internal/source/SourceBuildCacheLayout";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies first-run dependency prebuild discovery from project `references`
 * under active Node export conditions, and verifies `ttsc/register` caches and
 * reuses both the entry project and referenced workspace packages (#2122),
 * while the program keeps Node's own answer to Ctrl-C and SIGTERM.
 *
 * Any signal listener removes the default action that ends a process, so a
 * listener the preload installed kept every interrupted program alive
 * (samchon/ttsc#2198). Every start also spawned prebuild workers that only
 * restored stored builds (samchon/ttsc#2200).
 *
 * 1. Create a workspace where `apps/api` references `packages/lib` which
 *    references `packages/core`, both exporting `"development":
 *    "./src/index.ts"` and `"default": "./dist/index.js"`.
 * 2. On an empty store (no `.dependencies.json`), start
 *    `RuntimeDependencyPrebuild.start` without `--conditions=development` (must
 *    select no prebuild targets and write no manifest) and then with
 *    `--conditions=development` (must discover both referenced configs and
 *    write `prebuild-manifest.json`).
 * 3. Run `node --conditions=development --import <register> apps/api/src/index.ts`
 *    twice with the same `TTSC_CACHE_DIR` and `TTSC_EXPLAIN_CACHE=1`: both runs
 *    execute from TypeScript source, the first run records persistent builds
 *    and dependency hints, and the second run reuses cached builds for
 *    `apps/api`, `packages/lib`, and `packages/core` with zero `ineligible`
 *    refusals. The program counts its termination listeners in both runs.
 * 4. Edit `packages/lib` alone and run again. The first run starts prebuild
 *    workers, the second starts none, and the third starts them when
 *    `packages/lib` compiles.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises production RuntimeDependencyPrebuild.start and real child Node runs preloading `packages/ttsc/src/register.ts` against a real multi-package workspace with project references.
 * @evidence contracts/testing.md#independent-expectations Prebuild manifest presence/absence, authored stdout from TypeScript sources, `.dependencies.json` persistence, and `TTSC_EXPLAIN_CACHE` `reused` events per project are verified directly. Zero listeners is Node's own precondition for a signal's default action. The third run's total follows from the authored edit.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts absent vs active `--conditions=development` for cold prebuild seeding, and a cold first start, a warm second start and a start after a dependency's own edit under `ttsc/register`.
 * @evidence contracts/testing.md#execution-ownership Every temporary workspace and cache directory lives under os.tmpdir(); junctions/symlinks are unlinked and workers stopped before cleanup.
 */
export async function test_register_prebuilds_and_caches_referenced_workspace_packages(): Promise<void> {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-2122-register-refs-")),
  );
  const cacheDir = path.join(root, "cache");
  const storeDir = path.join(
    cacheDir,
    SourceBuildCacheLayout.RUNTIME_BUILD_CACHE_DIRNAME,
  );
  const orphanDir = path.join(
    cacheDir,
    SourceBuildCacheLayout.ORPHAN_CACHE_DIRNAME,
  );
  const links: string[] = [];
  const linkDir = (target: string, dest: string): void => {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.symlinkSync(
      target,
      dest,
      process.platform === "win32" ? "junction" : "dir",
    );
    links.push(dest);
  };
  try {
    fs.mkdirSync(path.join(root, "packages", "core", "src"), {
      recursive: true,
    });
    fs.mkdirSync(path.join(root, "packages", "lib", "src"), {
      recursive: true,
    });
    fs.mkdirSync(path.join(root, "apps", "api", "src"), { recursive: true });

    const tsReal = fs.realpathSync.native(
      path.join(TestProject.WORKSPACE_ROOT, "node_modules", "typescript"),
    );
    linkDir(tsReal, path.join(root, "node_modules", "typescript"));
    linkDir(
      path.join(root, "packages", "core"),
      path.join(root, "packages", "lib", "node_modules", "@org", "core"),
    );
    linkDir(
      path.join(root, "packages", "lib"),
      path.join(root, "apps", "api", "node_modules", "@org", "lib"),
    );

    const coreConfig = path.join(root, "packages", "core", "tsconfig.json");
    const libConfig = path.join(root, "packages", "lib", "tsconfig.json");
    const apiConfig = path.join(root, "apps", "api", "tsconfig.json");

    fs.writeFileSync(
      path.join(root, "packages", "core", "package.json"),
      JSON.stringify({
        name: "@org/core",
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
    fs.writeFileSync(
      coreConfig,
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
        },
        include: ["src/**/*.ts"],
      }),
    );
    const minimalGlobals =
      "interface Array<T> {}\ninterface Boolean {}\ninterface CallableFunction {}\ninterface Function {}\ninterface IArguments {}\ninterface NewableFunction {}\ninterface Number {}\ninterface Object {}\ninterface RegExp {}\ninterface String {}\n";
    fs.writeFileSync(
      path.join(root, "packages", "core", "src", "global.d.ts"),
      minimalGlobals,
    );
    fs.writeFileSync(
      path.join(root, "packages", "core", "src", "index.ts"),
      "export const base: number = 40;\n",
    );

    fs.writeFileSync(
      path.join(root, "packages", "lib", "package.json"),
      JSON.stringify({
        name: "@org/lib",
        type: "module",
        dependencies: { "@org/core": "workspace:*" },
        exports: {
          ".": {
            development: "./src/index.ts",
            types: "./dist/index.d.ts",
            default: "./dist/index.js",
          },
        },
      }),
    );
    fs.writeFileSync(
      libConfig,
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
        },
        include: ["src/**/*.ts"],
        references: [{ path: "../core" }],
      }),
    );
    fs.writeFileSync(
      path.join(root, "packages", "lib", "src", "global.d.ts"),
      minimalGlobals,
    );
    fs.writeFileSync(
      path.join(root, "packages", "lib", "src", "index.ts"),
      'import { base } from "@org/core";\nexport const total: number = base + 2;\n',
    );

    fs.writeFileSync(
      path.join(root, "apps", "api", "package.json"),
      JSON.stringify({
        name: "@org/api",
        type: "module",
        dependencies: { "@org/lib": "workspace:*" },
      }),
    );
    fs.writeFileSync(
      apiConfig,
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
      minimalGlobals,
    );
    const apiEntry = path.join(root, "apps", "api", "src", "index.ts");
    fs.writeFileSync(
      apiEntry,
      [
        "declare const console: { log(message: string): void };",
        "declare const process: { listenerCount(name: string): number };",
        'import { total } from "@org/lib";',
        "const listeners: number =",
        '  process.listenerCount("SIGINT") + process.listenerCount("SIGTERM");',
        "console.log(`total=${total} listeners=${listeners}`);",
        "",
      ].join("\n"),
    );

    // Prebuild declarations so `tsgo -p` resolves types cleanly across references
    for (const cfg of [coreConfig, libConfig]) {
      const built = runBuild({
        cwd: path.dirname(cfg),
        tsconfig: cfg,
        plugins: false,
        emit: true,
        quiet: true,
      });
      assert.equal(built.status, 0, built.stderr || built.stdout);
    }

    // 1. Cold RuntimeDependencyPrebuild seeding respects active Node conditions
    const noCondRun = path.join(root, "run-no-cond");
    fs.mkdirSync(noCondRun);
    const stopNoCond = RuntimeDependencyPrebuild.start({
      runDir: noCondRun,
      store: storeDir,
      orphanCacheDir: orphanDir,
      entry: apiEntry,
      tsconfig: apiConfig,
      projectRoot: path.join(root, "apps", "api"),
      plugins: undefined,
      execArgv: [],
      environment: () => ({ ...process.env, NODE_OPTIONS: "--inspect=0" }),
    });
    await stopNoCond();
    assert.equal(
      fs.existsSync(path.join(noCondRun, "prebuild-manifest.json")),
      false,
      "without --conditions=development, JS-default references should not trigger prebuild",
    );

    const devCondRun = path.join(root, "run-dev-cond");
    fs.mkdirSync(devCondRun);
    const stopDevCond = RuntimeDependencyPrebuild.start({
      runDir: devCondRun,
      store: storeDir,
      orphanCacheDir: orphanDir,
      entry: apiEntry,
      tsconfig: apiConfig,
      projectRoot: path.join(root, "apps", "api"),
      plugins: undefined,
      execArgv: ["--conditions=development"],
      // `--inspect=0` prevents worker spawn while still exercising project selection & manifest write
      environment: () => ({ ...process.env, NODE_OPTIONS: "--inspect=0" }),
    });
    await stopDevCond();
    assert.equal(
      fs.existsSync(path.join(devCondRun, "prebuild-manifest.json")),
      true,
      "with --conditions=development, cold prebuild should discover referenced workspace TS packages",
    );

    // 2. End-to-end `node --conditions=development --import <register>` across two starts
    await setTimeout(40);
    const loader = new URL(
      "../../../../../config/register-unit-loader.mjs",
      import.meta.url,
    ).href;
    const register = new URL(
      "../../../../../packages/ttsc/src/register.ts",
      import.meta.url,
    ).href;
    const buildPath = new URL(
      "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeBuildPath.ts",
      import.meta.url,
    ).href;
    const servePath = new URL(
      "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeServePath.ts",
      import.meta.url,
    ).href;
    const probeSource = new URL(
      "../../../../../packages/ttsc/src/launcher/internal/runtime/interopProbe.ts",
      import.meta.url,
    ).href;
    // Its exit listener precedes the one of register, which removes the runs.
    const bootstrap =
      "data:text/javascript," +
      encodeURIComponent(
        `import fs from "node:fs";
        import { registerHooks } from "node:module";
        registerHooks({
          resolve(specifier, context, nextResolve) {
            return nextResolve(specifier === ${JSON.stringify(probeSource.replace(/\.ts$/, ".js"))}
              ? ${JSON.stringify(probeSource)} : specifier, context);
          }
        });
        process.once("exit", () => fs.writeSync(2, "prebuilds=" +
          fs.readdirSync(process.env.TTSC_CACHE_DIR, { recursive: true })
            .filter((name) => name.endsWith("prebuild-manifest.json")).length + "\\n"));`,
      );

    const runRegister = (total: number, prebuilds: number) => {
      const result = spawnSync(
        process.execPath,
        [
          "--conditions=development",
          "--import",
          loader,
          "--import",
          bootstrap,
          "--import",
          buildPath,
          "--import",
          servePath,
          "--import",
          register,
          apiEntry,
        ],
        {
          cwd: path.join(root, "apps", "api"),
          encoding: "utf8",
          timeout: 60_000,
          windowsHide: true,
          env: {
            ...process.env,
            NODE_OPTIONS: undefined,
            TTSC_CACHE_DIR: cacheDir,
            TTSC_EXPLAIN_CACHE: "1",
            TTSC_TSGO_BINARY: undefined,
            TTSX_DISABLE_CACHE: undefined,
            TTSX_RUNTIME_CACHE_DIR: undefined,
            TTSX_RUNTIME_MANIFEST: undefined,
            TTSX_RUNTIME_RUN_DIR: undefined,
            TTSX_RUNTIME_RUNS_DIR: undefined,
          },
        },
      );
      assert.ifError(result.error);
      assert.equal(result.signal, null);
      assert.equal(
        result.status,
        0,
        `stdout=${result.stdout}\nstderr=${result.stderr}`,
      );
      assert.equal(result.stdout.trim(), `total=${total} listeners=0`);
      assert.match(
        result.stderr,
        new RegExp(`^prebuilds=${prebuilds}$`, "m"),
        "a run starts its workers at its first compile, if it has one",
      );
      return result.stderr
        .split(/\r?\n/)
        .filter((line) => line.startsWith("ttsx cache: "))
        .map(
          (line) =>
            JSON.parse(line.slice("ttsx cache: ".length)) as Record<
              string,
              unknown
            >,
        );
    };

    const firstEvents = runRegister(42, 1);
    assert.equal(
      firstEvents.some((event) => event.outcome === "ineligible"),
      false,
      `expected zero ineligible refusals on first register run, got: ${JSON.stringify(firstEvents)}`,
    );
    assert.equal(
      fs
        .readdirSync(storeDir)
        .some((name) => name.endsWith(".dependencies.json")),
      true,
      "expected register run to remember its used dependency projects in the build store",
    );

    const secondEvents = runRegister(42, 0);
    assert.equal(
      secondEvents.some((event) => event.outcome === "ineligible"),
      false,
      `expected zero ineligible refusals on second register run, got: ${JSON.stringify(secondEvents)}`,
    );
    for (const expectedProject of [apiConfig, libConfig, coreConfig]) {
      assert.equal(
        secondEvents.some(
          (event) =>
            event.outcome === "reused" && event.project === expectedProject,
        ),
        true,
        `expected second register run to reuse cached build for ${expectedProject}, got: ${JSON.stringify(secondEvents)}`,
      );
    }

    // The entry compiles against the package's declarations, so an edit of the
    // package's source alone leaves the entry's build stored.
    fs.writeFileSync(
      path.join(root, "packages", "lib", "src", "index.ts"),
      'import { base } from "@org/core";\nexport const total: number = base + 3;\n',
    );
    const editedEvents = runRegister(43, 1);
    assert.equal(
      editedEvents.some(
        (event) => event.outcome === "reused" && event.project === apiConfig,
      ),
      true,
      `expected the edited package to leave the entry stored, got: ${JSON.stringify(editedEvents)}`,
    );
  } finally {
    for (const dest of links.reverse()) {
      try {
        if (process.platform === "win32") fs.rmdirSync(dest);
        else fs.unlinkSync(dest);
      } catch {
        // Already removed.
      }
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
}
