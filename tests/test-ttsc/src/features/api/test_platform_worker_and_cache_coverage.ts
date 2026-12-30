import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { handleTransformProjectWorkerRequest } from "../../../../../packages/ttsc/src/compiler/internal/handleTransformProjectWorkerRequest";
import { environmentInputReader } from "../../../../../packages/ttsc/src/compiler/internal/input/environmentInputReader";
import { resolveNativePackagePath } from "../../../../../packages/ttsc/src/compiler/internal/project/resolveNativePackagePath";
import { resolveOwningProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/resolveOwningProjectConfig";
import { tellSkippedPackage } from "../../../../../packages/ttsc/src/compiler/internal/project/tellSkippedPackage";
import { TrustedPreloadGraph } from "../../../../../packages/ttsc/src/internal/TrustedPreloadGraph";
import { inlineServedSourceMap } from "../../../../../packages/ttsc/src/launcher/internal/inlineServedSourceMap";
import { runRuntimeDependencyPrebuild } from "../../../../../packages/ttsc/src/launcher/internal/runRuntimeDependencyPrebuild";
import { RuntimeModuleFormat } from "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeModuleFormat";
import { FseventsStreams } from "../../../../../packages/ttsc/src/launcher/internal/watch/FseventsStreams";
import { serveWatchTopologyOpening } from "../../../../../packages/ttsc/src/launcher/internal/watch/serveWatchTopologyOpening";
import { requireConditions } from "../../../../../packages/ttsc/src/plugin/internal/load/requireConditions";
import { collectClockProbes } from "../../../../../packages/ttsc/src/plugin/internal/source/collectClockProbes";
import { ensureExecutableGoToolchain } from "../../../../../packages/ttsc/src/plugin/internal/source/ensureExecutableGoToolchain";
import { handlePluginBuildEnvironmentWorkerRequest } from "../../../../../packages/ttsc/src/plugin/internal/source/handlePluginBuildEnvironmentWorkerRequest";
import { legacyGlobalCacheTargets } from "../../../../../packages/ttsc/src/plugin/internal/source/legacyGlobalCacheTargets";
import { readPluginSourceDirectory } from "../../../../../packages/ttsc/src/plugin/internal/source/readPluginSourceDirectory";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies parameterized platform branches, extracted worker request handlers,
 * `requireConditions`, `TrustedPreloadGraph.walkModuleGraph`,
 * `resolveOwningProjectConfig` expansion invalidation, and bounded cache
 * eviction caps.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises production platform helpers, worker handlers, module graph walker, config owner resolver and bounded caches directly.
 * @evidence contracts/testing.md#independent-expectations Authored fixtures, cross-OS platform strings, fake ports/workers and cap counts determine every expected outcome.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts win32/darwin/linux branches, valid vs throwing worker messages, cyclic vs malformed module graphs, cached vs mutated referenced tsconfigs, and cache sizes below vs above eviction caps.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit over one private temp directory; starts no processes or real worker threads.
 */
export async function test_platform_worker_and_cache_coverage(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-platform-worker-cache-"),
  );
  const ledger = new TestFailureLedger();

  ledger.row("requireConditions discovers and memoizes conditions once", () => {
    const first = requireConditions();
    const second = requireConditions();
    assert.ok(Array.isArray(first));
    assert.ok(first!.includes("node") || first!.includes("require"));
    assert.equal(second, first, "requireConditions must memoize its array");
  });

  ledger.row(
    "TrustedPreloadGraph.walkModuleGraph handles cycles, builtins and invalid nodes",
    () => {
      const fileA = path.join(root, "mod-a.cjs");
      const fileB = path.join(root, "mod-b.cjs");
      const dirNotFile = path.join(root, "not-a-file");
      fs.writeFileSync(fileA, "module.exports = 1;\n");
      fs.writeFileSync(fileB, "module.exports = 2;\n");
      fs.mkdirSync(dirNotFile);

      // Empty roots -> null.
      assert.equal(TrustedPreloadGraph.walkModuleGraph([], {}), null);
      // Missing root in cache -> null.
      assert.equal(TrustedPreloadGraph.walkModuleGraph([fileA], {}), null);

      // Cyclic graph + builtin exclusion -> sorted unique physical files.
      const modA = { id: fileA, filename: fileA, children: [] as unknown[] };
      const modB = { id: fileB, filename: fileB, children: [] as unknown[] };
      const builtinMod = { id: "node:fs", filename: "node:fs", children: [] };
      modA.children.push(modB, builtinMod);
      modB.children.push(modA);
      assert.deepEqual(
        TrustedPreloadGraph.walkModuleGraph([fileA], {
          [fileA]: modA as never,
          [fileB]: modB as never,
        }),
        [fileA, fileB].sort(),
      );

      // Non-absolute filename -> null.
      assert.equal(
        TrustedPreloadGraph.walkModuleGraph([fileA], {
          [fileA]: {
            id: "rel",
            filename: "relative.cjs",
            children: [],
          } as never,
        }),
        null,
      );

      // Directory instead of regular file -> null.
      assert.equal(
        TrustedPreloadGraph.walkModuleGraph([dirNotFile], {
          [dirNotFile]: {
            id: dirNotFile,
            filename: dirNotFile,
            children: [],
          } as never,
        }),
        null,
      );

      // Non-array children -> null.
      assert.equal(
        TrustedPreloadGraph.walkModuleGraph([fileA], {
          [fileA]: {
            id: fileA,
            filename: fileA,
            children: "bad",
          } as never,
        }),
        null,
      );

      // Non-object child entry -> null.
      assert.equal(
        TrustedPreloadGraph.walkModuleGraph([fileA], {
          [fileA]: {
            id: fileA,
            filename: fileA,
            children: [null],
          } as never,
        }),
        null,
      );

      // Only builtin root -> physicalFiles empty -> null.
      assert.equal(
        TrustedPreloadGraph.walkModuleGraph([fileA], {
          [fileA]: builtinMod as never,
        }),
        null,
      );
    },
  );

  ledger.row(
    "resolveOwningProjectConfig invalidates cached expansions when referenced tsconfig changes",
    () => {
      const ws = path.join(root, "ws-exp");
      const pkgA = path.join(ws, "pkg-a");
      fs.mkdirSync(pkgA, { recursive: true });
      const rootConfig = path.join(ws, "tsconfig.json");
      const pkgConfig = path.join(pkgA, "tsconfig.json");
      const fileInA = path.join(pkgA, "index.ts");
      const laterFileInA = path.join(pkgA, "added.ts");
      fs.writeFileSync(fileInA, "export const x = 1;\n");
      fs.writeFileSync(laterFileInA, "export const y = 2;\n");
      fs.writeFileSync(
        rootConfig,
        JSON.stringify({ files: [], references: [{ path: "./pkg-a" }] }),
      );
      fs.writeFileSync(pkgConfig, JSON.stringify({ files: ["index.ts"] }));

      const expansions = new Map();
      const configs = new Map();
      let listCalls = 0;
      const expand = (config: string) => {
        ++listCalls;
        const parsed = JSON.parse(fs.readFileSync(config, "utf8")) as {
          files?: string[];
        };
        const files = new Set(
          (parsed.files ?? []).map((f) =>
            path.resolve(path.dirname(config), f),
          ),
        );
        return {
          complete: true,
          files,
          takenAt: Date.now() + 60_000,
        };
      };

      // First lookup populates expansion cache for pkgConfig -> finds fileInA.
      assert.equal(
        resolveOwningProjectConfig({
          configs,
          expand,
          expansions,
          file: fileInA,
          tsconfig: rootConfig,
        }),
        pkgConfig,
      );
      const callsAfterFirst = listCalls;

      // Second lookup for same file reuses cached expansion (0 extra expand calls).
      assert.equal(
        resolveOwningProjectConfig({
          configs,
          expand,
          expansions,
          file: fileInA,
          tsconfig: rootConfig,
        }),
        pkgConfig,
      );
      assert.equal(
        listCalls,
        callsAfterFirst,
        "cached expansion must avoid re-listing files",
      );

      // Edit pkgConfig to include added.ts; cached expansion misses and must
      // invalidate because pkgConfig's signature moved!
      fs.writeFileSync(
        pkgConfig,
        JSON.stringify({
          files: ["index.ts", "added.ts"],
          compilerOptions: { strict: true },
        }),
      );
      assert.equal(
        resolveOwningProjectConfig({
          configs,
          expand,
          expansions,
          file: laterFileInA,
          tsconfig: rootConfig,
        }),
        pkgConfig,
      );
      assert.ok(
        listCalls > callsAfterFirst,
        "mutated referenced tsconfig must re-expand",
      );
    },
  );

  ledger.row(
    "parameterized platform helpers exercise win32, darwin and linux branches",
    () => {
      // environmentInputReader: win32 vs linux vs function
      const winReader = environmentInputReader(
        { foo: "lower", FOO: "upper", empty: "" },
        "win32",
      );
      assert.equal(winReader("Foo"), "upper");
      assert.equal(winReader("EMPTY"), "");
      assert.equal(winReader("MISSING"), null);
      const linuxReader = environmentInputReader({ Foo: "exact" }, "linux");
      assert.equal(linuxReader("Foo"), "exact");
      assert.equal(linuxReader("foo"), null);
      assert.equal(linuxReader("toString"), null);
      const fnReader = environmentInputReader((k) =>
        k === "A" ? "1" : undefined,
      );
      assert.equal(fnReader("A"), "1");
      assert.equal(fnReader("B"), null);

      // legacyGlobalCacheTargets: win32, darwin, linux
      const fakeHome = path.join(root, "home");
      const fakeTmp = path.join(root, "tmp");
      const fakeXdg = path.join(root, "xdg");
      const fakeLocal = path.join(root, "localapp");
      const dirs = { homedir: () => fakeHome, tmpdir: () => fakeTmp };
      const winTargets = legacyGlobalCacheTargets(
        { XDG_CACHE_HOME: fakeXdg, localappdata: fakeLocal },
        dirs,
        "win32",
      );
      assert.ok(winTargets.some((t) => t.startsWith(fakeLocal)));
      assert.ok(winTargets.some((t) => t.includes("AppData")));
      const darwinTargets = legacyGlobalCacheTargets({}, dirs, "darwin");
      assert.ok(darwinTargets.some((t) => t.includes("Library")));
      const linuxTargets = legacyGlobalCacheTargets(
        { XDG_CACHE_HOME: fakeXdg },
        dirs,
        "linux",
      );
      assert.ok(linuxTargets.some((t) => t.startsWith(fakeXdg)));
      assert.ok(linuxTargets.some((t) => t.endsWith("ttsc-orphan")));

      // FseventsStreams.load: valid, invalid shape, throwing require
      const warnings: string[] = [];
      const valid = FseventsStreams.load(
        () => ({ watch: () => async () => undefined }),
        (_m, opts) => warnings.push(opts.code),
      );
      assert.ok(valid instanceof FseventsStreams);
      assert.equal(warnings.length, 0);

      assert.equal(
        FseventsStreams.load(
          () => ({ notWatch: true }),
          (_m, opts) => warnings.push(opts.code),
        ),
        null,
      );
      assert.equal(
        FseventsStreams.load(
          () => {
            throw new Error("missing optional fsevents");
          },
          (_m, opts) => warnings.push(opts.code),
        ),
        null,
      );
      assert.deepEqual(warnings, [
        "TTSC_WATCH_FSEVENTS_UNAVAILABLE",
        "TTSC_WATCH_FSEVENTS_UNAVAILABLE",
      ]);

      // readPluginSourceDirectory: win32 branch
      const srcDir = path.join(root, "plugin-src");
      fs.mkdirSync(srcDir, { recursive: true });
      fs.writeFileSync(path.join(srcDir, "main.go"), "package main\n");
      const winEntries = [...readPluginSourceDirectory(srcDir, "win32")];
      assert.deepEqual(
        winEntries.map((e) => e.name),
        ["main.go"],
      );

      // ensureExecutableGoToolchain: win32 & relative path early returns
      ensureExecutableGoToolchain(path.join(root, "go"), true, "win32");
      ensureExecutableGoToolchain("relative/go", true, "linux");

      // resolveNativePackagePath: win32 direct delegation
      const fakeRequire = Object.assign(() => undefined, {
        resolve: (specifier: string) => `resolved:${specifier}`,
      }) as unknown as NodeRequire;
      assert.equal(
        resolveNativePackagePath(
          fakeRequire,
          root,
          "pkg-x",
          "extended config",
          () => undefined,
          "win32",
        ),
        "resolved:pkg-x",
      );
    },
  );

  await ledger.rowAsync(
    "extracted worker handlers process success, errors and retire cleanly",
    async () => {
      // handleTransformProjectWorkerRequest
      let adoptedEnv: Record<string, string | undefined> | undefined;
      const okReply = handleTransformProjectWorkerRequest(
        {
          context: { plugins: [] } as never,
          env: { A: "1" },
          resident: {} as never,
          serializedPlugins: [],
        },
        {
          adoptEnvironment: (env) => {
            adoptedEnv = env;
          },
          transform: () => ({ diagnostics: [], files: [] }) as never,
        },
      );
      assert.deepEqual(adoptedEnv, { A: "1" });
      assert.ok("output" in okReply);

      const errReply = handleTransformProjectWorkerRequest(
        {
          context: { plugins: [] } as never,
          env: {},
          resident: {} as never,
          serializedPlugins: [],
        },
        {
          adoptEnvironment: () => undefined,
          transform: () => {
            throw new Error("transform failed");
          },
        },
      );
      assert.ok("thrown" in errReply);

      // serveWatchTopologyOpening
      let closed = false;
      const posted: unknown[] = [];
      serveWatchTopologyOpening(
        { retire: true },
        {
          close: () => {
            closed = true;
          },
        },
      );
      assert.equal(closed, true);

      let opened = false;
      serveWatchTopologyOpening(
        {
          options: {} as never,
          port: { postMessage: (msg: unknown) => posted.push(msg) } as never,
        },
        { close: () => undefined },
        () => {
          opened = true;
        },
      );
      assert.equal(opened, true);
      assert.equal(posted.length, 0);

      serveWatchTopologyOpening(
        {
          options: {} as never,
          port: { postMessage: (msg: unknown) => posted.push(msg) } as never,
        },
        { close: () => undefined },
        () => {
          throw new Error("open failed");
        },
      );
      assert.equal(posted.length, 1);
      assert.equal((posted[0] as { event: string }).event, "failure");

      // handlePluginBuildEnvironmentWorkerRequest
      let openedProjectRoot: string | undefined;
      const envOk = handlePluginBuildEnvironmentWorkerRequest(
        {
          batchFlags: null,
          directory: root,
          env: {},
          projectRoot: root,
        },
        {
          openIdentities: (opts) => {
            openedProjectRoot = opts.projectRoot;
            return undefined;
          },
          readEnvironment: () => ({ goVersion: "1.27" }) as never,
        },
      );
      assert.equal(openedProjectRoot, root);
      assert.ok("environment" in envOk);

      const envErr = handlePluginBuildEnvironmentWorkerRequest(
        { batchFlags: null, directory: root, env: {} },
        {
          readEnvironment: () => {
            throw new Error("env read boom");
          },
        },
      );
      assert.ok("thrown" in envErr);

      // runRuntimeDependencyPrebuild
      const events: string[] = [];
      await runRuntimeDependencyPrebuild(["a.json", "b.json", "c.json"], {
        prebuild: (cfg) => {
          events.push(`prebuild:${cfg}`);
          if (cfg === "b.json") throw new Error("b failed");
        },
        publishPrebuilt: async () => {
          events.push("publish");
        },
      });
      assert.deepEqual(events, [
        "prebuild:a.json",
        "publish",
        "prebuild:b.json",
        "prebuild:c.json",
        "publish",
      ]);
    },
  );

  ledger.row("bounded process caches evict cleanly past their caps", () => {
    // tellSkippedPackage (cap 256)
    const notices: string[] = [];
    const emit = (text: string) => notices.push(text);
    for (let i = 0; i < 260; ++i)
      tellSkippedPackage(`pkg-${i}`, root, `/bad/${i}`, emit);
    assert.equal(notices.length, 260);
    // pkg-259 is still cached -> 0 new notice; pkg-0 was evicted -> 1 new notice.
    tellSkippedPackage("pkg-259", root, "/bad/259", emit);
    assert.equal(notices.length, 260);
    tellSkippedPackage("pkg-0", root, "/bad/0", emit);
    assert.equal(notices.length, 261);

    // collectClockProbes (cap 64)
    for (let i = 0; i < 68; ++i)
      collectClockProbes(path.join(root, `missing-probe-dir-${i}`));

    // inlineServedSourceMap (cap 128)
    for (let i = 0; i < 135; ++i) {
      const out = inlineServedSourceMap(
        `exports.x = ${i};\n`,
        path.join(root, `out-${i}.js`),
        path.join(root, `src-${i}.ts`),
        () => null,
        true,
      );
      assert.equal(out, `exports.x = ${i};\n`);
    }

    // RuntimeModuleFormat (cap 256)
    for (let i = 0; i < 262; ++i) {
      const fmt = RuntimeModuleFormat.moduleFormat(
        path.join(root, `pkg-${i}`, "index.ts"),
        null,
      );
      assert.equal(fmt, "commonjs");
    }
  });

  ledger.throwIfFailed("Platform, worker and cache coverage tests failed");
}
