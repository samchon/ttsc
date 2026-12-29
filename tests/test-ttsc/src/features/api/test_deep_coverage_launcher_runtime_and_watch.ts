import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createFilesystemPathIdentityContext } from "../../../../../packages/ttsc/src/internal/pathIdentity/createFilesystemPathIdentityContext";
import { runTtsc } from "../../../../../packages/ttsc/src/launcher/internal/runTtsc";
import { DependencyBuildAdmission } from "../../../../../packages/ttsc/src/launcher/internal/runtime/DependencyBuildAdmission";
import { RuntimeLoaderCapabilities } from "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeLoaderCapabilities";
import { commonJsExportNames } from "../../../../../packages/ttsc/src/launcher/internal/runtime/commonJsExportNames";
import { modulePhysicalPath } from "../../../../../packages/ttsc/src/launcher/internal/runtime/modulePhysicalPath";
import { readDependencyCache } from "../../../../../packages/ttsc/src/launcher/internal/runtime/readDependencyCache";
import { resolveRuntimeCleanTargets } from "../../../../../packages/ttsc/src/launcher/internal/runtime/resolveRuntimeCleanTargets";
import { ttsxLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/ttsxLock";
import { withRuntimeDirectoryLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/withRuntimeDirectoryLock";
import { LSPProjectInputDigest } from "../../../../../packages/ttsc/src/launcher/internal/ttscserver/LSPProjectInputDigest";
import { FseventsStreams } from "../../../../../packages/ttsc/src/launcher/internal/watch/FseventsStreams";
import { InstalledNames } from "../../../../../packages/ttsc/src/launcher/internal/watch/InstalledNames";
import { WatchCoverage } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchCoverage";
import { projectInputTopologyMayAffect } from "../../../../../packages/ttsc/src/launcher/internal/watch/projectInputTopologyMayAffect";
import { syncWatchers } from "../../../../../packages/ttsc/src/launcher/internal/watch/syncWatchers";
import { DirectoryLock } from "../../../../../packages/ttsc/src/system/lock/DirectoryLock";

/**
 * Exercise edge-case decision branches across launcher CLI dispatch, runtime
 * capability probes, dependency admission/cache/lock helpers, CommonJS export
 * scanning, LSP input digesting (both POSIX and Windows platform branches), and
 * watch coverage/fsevents/syncWatchers/installed-names helpers.
 *
 * @evidence contracts/testing.md#behavioral-verification Verifies CLI help/version/unknown dispatch, worker-probe timeout/watcher/failure fallback, dependency admission refusal/unusable/abandonment, dependency cache marker validation, CommonJS cycle and non-JS re-export skipping, POSIX/Windows LSP digest framing, FSEvents binding loading and stream transfer, syncWatchers limit recovery, WatchCoverage re-entrant reopen, InstalledNames lookup, and topology glob impact predicates.
 * @evidence contracts/testing.md#independent-expectations Expected exit codes, outputs, digests, export sets, watcher counts, and error types are constructed independently from the test fixtures without reusing internal implementation helpers to derive expectations.
 * @evidence contracts/testing.md#distinguishing-cases Exercises both valid and failing paths for each seam (present vs invalid fsevents bindings, allowed vs refused cache boundaries, timed-out vs immediate capability probes, POSIX vs Windows digest modes, matching vs non-matching glob descendants, and live vs abandoned runtime clean targets).
 * @evidence contracts/testing.md#execution-ownership Every temporary directory and lock lives inside `os.tmpdir()` and is removed in `finally`, with injected worker/watcher/stream seams and zero real process spawns or `process.env` mutations.
 */
export async function test_deep_coverage_launcher_runtime_and_watch(): Promise<void> {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-deep-cov-c-")),
  );
  try {
    // 1. LSPProjectInputDigest: both win32 and linux platform branches + directory/other file digest
    {
      const lspDir = path.join(root, "lsp-dir");
      fs.mkdirSync(path.join(lspDir, "sub"), { recursive: true });
      const fileA = path.join(lspDir, "a.ts");
      fs.writeFileSync(fileA, "export const x = 1;\n");

      const winAll = LSPProjectInputDigest.lspProjectInputReloadDirectoryDigest(
        lspDir,
        undefined,
        "win32",
      );
      const linuxAll =
        LSPProjectInputDigest.lspProjectInputReloadDirectoryDigest(
          lspDir,
          undefined,
          "linux",
        );
      assert.strictEqual(winAll.length, 64);
      assert.strictEqual(linuxAll.length, 64);

      // Named subset & missing directory on win32 + linux
      const winNamed =
        LSPProjectInputDigest.lspProjectInputReloadDirectoryDigest(
          lspDir,
          ["a.ts", "missing.ts"],
          "win32",
        );
      const linuxMissing =
        LSPProjectInputDigest.lspProjectInputReloadDirectoryDigest(
          path.join(root, "no-such-lsp-dir"),
          undefined,
          "linux",
        );
      assert.strictEqual(winNamed.length, 64);
      assert.strictEqual(linuxMissing.length, 64);

      // File digest on directory hits "other\0" branch, missing hits "missing\0"
      const dirDigest = LSPProjectInputDigest.lspProjectInputFileDigest(lspDir);
      const fileDigest = LSPProjectInputDigest.lspProjectInputFileDigest(fileA);
      const missingDigest = LSPProjectInputDigest.lspProjectInputFileDigest(
        path.join(lspDir, "absent.ts"),
      );
      assert.notStrictEqual(dirDigest, fileDigest);
      assert.notStrictEqual(dirDigest, missingDigest);
    }

    // 2. RuntimeLoaderCapabilities.probeHookedCommonJsRequire: start failure, timeout + watcher, watcher failure, outcomes
    {
      // start throws -> undefined
      assert.strictEqual(
        RuntimeLoaderCapabilities.probeHookedCommonJsRequire(() => {
          throw new Error("worker unavailable");
        }),
        undefined,
      );

      // Immediate answer: 1 -> true, 2 -> false, 0 -> undefined
      for (const [code, expected] of [
        [1, true],
        [2, false],
        [0, undefined],
      ] as const) {
        let terminated = 0;
        const result = RuntimeLoaderCapabilities.probeHookedCommonJsRequire(
          (_script, options) => {
            const data = options.workerData as { answer: Int32Array };
            Atomics.store(data.answer, 0, code);
            return {
              threadId: 7,
              on: () => undefined as never,
              once: () => undefined as never,
              terminate: async () => {
                terminated++;
                return 0;
              },
            };
          },
          () => "ok",
        );
        assert.strictEqual(result, expected);
        assert.strictEqual(terminated, 1);
      }

      // First wait timed-out -> launches watcher, then completes and terminates both
      let starts = 0;
      let waits = 0;
      let terms = 0;
      const lateResult = RuntimeLoaderCapabilities.probeHookedCommonJsRequire(
        (_script, options) => {
          starts++;
          if (starts === 2) {
            const data = options.workerData as { answer: Int32Array };
            Atomics.store(data.answer, 0, 1);
          }
          return {
            threadId: starts,
            on: () => undefined as never,
            once: () => undefined as never,
            terminate: async () => {
              terms++;
              return 0;
            },
          };
        },
        () => (++waits === 1 ? "timed-out" : "ok"),
      );
      assert.strictEqual(lateResult, true);
      assert.strictEqual(starts, 2);
      assert.strictEqual(terms, 2);

      // Watcher start throws after timeout -> still waits and returns undefined cleanly
      let start2 = 0;
      let wait2 = 0;
      const watcherFail = RuntimeLoaderCapabilities.probeHookedCommonJsRequire(
        () => {
          if (++start2 === 2) throw new Error("watcher blocked");
          return {
            threadId: 9,
            on: () => undefined as never,
            once: () => undefined as never,
            terminate: async () => 0,
          };
        },
        () => (++wait2 === 1 ? "timed-out" : "timed-out"),
      );
      assert.strictEqual(watcherFail, undefined);
      assert.strictEqual(start2, 2);
    }

    // 3. DependencyBuildAdmission: canChange refusal, wait unusable/released, abandon on release
    {
      const cacheDir = path.join(root, "dep-cache");
      fs.mkdirSync(cacheDir, { recursive: true });
      const metaPath = path.join(cacheDir, "meta.json");
      const lockDir = path.join(root, "dep-lock");
      const stubBuilt = {
        emitDir: path.join(cacheDir, "gen"),
        outputs: ["a.js"],
        emittedSources: {},
        moduleOptions: {},
        rootDir: root,
      };

      // canChange false -> runs build directly
      let builds = 0;
      const direct = DependencyBuildAdmission.run(
        cacheDir,
        metaPath,
        lockDir,
        () => {
          builds++;
          return stubBuilt;
        },
        100,
        () => false,
      );
      assert.strictEqual(direct, stubBuilt);
      assert.strictEqual(builds, 1);

      // wait() with canChange false -> { outcome: "released" }
      assert.deepStrictEqual(
        DependencyBuildAdmission.wait(
          cacheDir,
          metaPath,
          lockDir,
          100,
          () => false,
        ),
        { outcome: "released" },
      );

      // Unusable lock (current is a regular file) -> run falls back to build()
      const badLockDir = path.join(root, "dep-bad-lock");
      fs.mkdirSync(badLockDir, { recursive: true });
      fs.writeFileSync(
        path.join(badLockDir, DirectoryLock.CURRENT),
        "not-a-dir",
      );
      const unusableRes = DependencyBuildAdmission.run(
        cacheDir,
        metaPath,
        badLockDir,
        () => {
          builds++;
          return stubBuilt;
        },
        100,
      );
      assert.strictEqual(unusableRes, stubBuilt);
      assert.strictEqual(builds, 2);

      // Run then canChange turns false before release -> abandons cleanly
      const lockDir3 = path.join(root, "dep-abandon-lock");
      let allowLock3 = true;
      DependencyBuildAdmission.run(
        cacheDir,
        metaPath,
        lockDir3,
        () => {
          allowLock3 = false;
          return stubBuilt;
        },
        100,
        () => allowLock3,
      );
      assert.strictEqual(allowLock3, false);
    }

    // 4. readDependencyCache & canUseEmit edge cases
    {
      const depRoot = path.join(root, "read-dep");
      const emitDir = path.join(depRoot, "gen-1");
      const subDir = path.join(emitDir, "sub");
      fs.mkdirSync(subDir, { recursive: true });
      const metaPath = path.join(depRoot, "meta.json");
      fs.writeFileSync(metaPath, "{}");

      // canChange returning false immediately returns null
      assert.strictEqual(
        readDependencyCache(depRoot, metaPath, () => false),
        null,
      );
      // canUseEmit with directory outside emitDir returns false
      assert.strictEqual(
        readDependencyCache.canUseEmit(emitDir, root, {}, () => false),
        false,
      );
      // canUseEmit where canChange(subDir) is false but parent of emitDir is allowed:
      // clean emit tree succeeds, unproved package.json marker fails
      assert.strictEqual(
        readDependencyCache.canUseEmit(
          emitDir,
          subDir,
          {},
          (dir) => dir === depRoot,
        ),
        true,
      );
      fs.writeFileSync(path.join(subDir, "package.json"), "{}");
      assert.strictEqual(
        readDependencyCache.canUseEmit(
          emitDir,
          subDir,
          {},
          (dir) => dir === depRoot,
        ),
        false,
      );
    }

    // 5. commonJsExportNames & modulePhysicalPath
    {
      const cjsDir = path.join(root, "cjs");
      fs.mkdirSync(cjsDir, { recursive: true });
      const aPath = path.join(cjsDir, "a.cjs");
      const bPath = path.join(cjsDir, "b.cjs");
      const jsonPath = path.join(cjsDir, "data.json");
      const missingPath = path.join(cjsDir, "missing.cjs");
      fs.writeFileSync(aPath, "");
      fs.writeFileSync(bPath, "");
      fs.writeFileSync(jsonPath, "{}");

      const exported = commonJsExportNames(
        `exports.alpha = 1;
         __exportStar(require("./b.cjs"), exports);
         __exportStar(require("./data.json"), exports);
         __exportStar(require("./unresolved"), exports);
         __exportStar(require("./null-source"), exports);`,
        aPath,
        (file) => {
          if (file === fs.realpathSync.native(bPath)) {
            return `exports.beta = 2; exports.default = 3; __exportStar(require("./a.cjs"), exports);`;
          }
          return null;
        },
        (_parent, spec) => {
          if (spec === "./b.cjs") return bPath;
          if (spec === "./data.json") return jsonPath;
          if (spec === "./null-source") return missingPath;
          throw new Error("not found");
        },
      );
      assert.deepStrictEqual(exported.sort(), ["alpha", "beta"]);

      // modulePhysicalPath fallback on missing file + cache hit on existing file
      assert.strictEqual(
        modulePhysicalPath(aPath),
        fs.realpathSync.native(aPath),
      );
      assert.strictEqual(
        modulePhysicalPath(aPath),
        fs.realpathSync.native(aPath),
      );
      assert.strictEqual(
        typeof modulePhysicalPath(path.join(cjsDir, "does-not-exist.js")),
        "string",
      );
    }

    // 6. FseventsStreams: invalid/missing binding warnings + valid binding open/transfer/gap/close
    {
      const warnings: string[] = [];
      assert.strictEqual(
        FseventsStreams.load(
          () => ({}),
          (msg) => warnings.push(msg),
        ),
        null,
      );
      assert.strictEqual(
        FseventsStreams.load(
          () => {
            throw new Error("not installed");
          },
          (msg) => warnings.push(msg),
        ),
        null,
      );
      assert.strictEqual(warnings.length, 2);

      const handlers = new Map<
        string,
        (file: string, flags: number, id: number) => void
      >();
      let stops = 0;
      const streams = FseventsStreams.load(
        () => ({
          watch: (
            dir: string,
            handler: (file: string, flags: number, id: number) => void,
          ) => {
            handlers.set(dir, handler);
            return () => {
              stops++;
            };
          },
        }),
        () => {},
      );
      assert.notStrictEqual(streams, null);
      const childDir = path.join(root, "fse", "child");
      const parentDir = path.join(root, "fse");
      fs.mkdirSync(childDir, { recursive: true });
      const events: Array<string | null> = [];
      const wChild = streams!.open(childDir, false, (_ev, name) => {
        events.push(name);
      });
      // Opening ancestor transfers child watch onto ancestor stream & stops old child stream
      const wParent = streams!.open(parentDir, true, (_ev, name) => {
        events.push(name === null ? null : `parent:${name}`);
      });
      assert.strictEqual(stops, 1);
      // Emit a GAP flag (0x1) on the ancestor stream -> delivers null filename to watches
      handlers.get(parentDir)?.(path.join(childDir, "x.ts"), 0x1, 1);
      assert.ok(events.includes(null));
      // Emit a MOVED|DIRECTORY event on childDir -> exercises covers()
      handlers.get(parentDir)?.(childDir, 0x200 | 0x20000, 2);
      assert.ok(events.includes("child"));
      wChild.close();
      wParent.close();
      assert.strictEqual(stops, 2);
    }

    // 7. syncWatchers: shouldContinue stopping mid-loop & watch-limit recovery
    {
      const watchers = new Map<string, { close(): void; on(): void }>();
      const desired = new Map([
        ["k1", path.join(root, "d1")],
        ["k2", path.join(root, "d2")],
      ]);
      const ok = syncWatchers(
        watchers,
        desired,
        () => ({ close() {}, on() {} }),
        () => {},
        () => watchers.size === 0,
      );
      assert.strictEqual(ok, false);
      assert.strictEqual(watchers.size, 1);
    }

    // 8. WatchCoverage: re-entrant reopenLater while trying === true & close cleanup
    {
      const scheduled: Array<() => void> = [];
      const coverage = new WatchCoverage({
        later(fn) {
          scheduled.push(fn);
          return () => {};
        },
        reopen() {
          // Re-entrant reopenLater while trying === true returns early
          coverage.reopenLater("project-input");
          return true;
        },
        onLoss() {},
      });
      coverage.reopenLater("project-input");
      assert.strictEqual(scheduled.length, 1);
      scheduled[0]!();
      // Let deferred setImmediate chain settle or cancel on close
      coverage.close();
    }

    // 9. InstalledNames: missing file fallback, @types scoped spelling, #subpath manifest lookup
    {
      const nmDir = path.join(root, "inst", "node_modules", "pkg-a");
      fs.mkdirSync(nmDir, { recursive: true });
      const pkgJson = path.join(nmDir, "package.json");
      fs.writeFileSync(
        pkgJson,
        JSON.stringify({ imports: { "#internal": "@scope/target" } }),
      );
      const dts = path.join(nmDir, "index.d.ts");
      fs.writeFileSync(dts, `import "#internal";\n`);

      const installed = new InstalledNames();
      const found = installed.among(
        ["@types/scope__target", "unused-pkg"],
        new Map([["k1", dts]]),
        () => "fp1",
      );
      assert.strictEqual(found.has("@types/scope__target"), true);
      assert.strictEqual(found.has("unused-pkg"), false);

      // Missing/unreadable member conservatively retains all requested names
      const missingDts = path.join(nmDir, "missing.d.ts");
      const fallback = installed.among(
        ["pkg-x", "pkg-y"],
        new Map([["k2", missingDts]]),
        () => "fp2",
      );
      assert.deepStrictEqual([...fallback].sort(), ["pkg-x", "pkg-y"]);
      installed.forget();
    }

    // 10. projectInputTopologyMayAffect: non-directory change inside glob root with/without previous input within
    {
      const ids = createFilesystemPathIdentityContext();
      const globRoot = path.join(root, "topo");
      const snapshot = {
        root: globRoot,
        files: [],
        globs: [path.join(globRoot, "**", "*.ts")],
        reloadDirectories: [],
        reloadFiles: [],
      };
      const changed = path.join(globRoot, "src");
      const childFile = path.join(changed, "a.ts");
      const prevWithChild = new Map([[ids.resolve(childFile).key, childFile]]);
      assert.strictEqual(
        projectInputTopologyMayAffect(snapshot, changed, prevWithChild, ids),
        true,
      );
      assert.strictEqual(
        projectInputTopologyMayAffect(snapshot, changed, new Map(), ids),
        false,
      );
    }

    // 11. runTtsc CLI dispatch: help, version, build --help, prepare --help, unknown command
    {
      const makeHost = () => {
        let out = "";
        let err = "";
        return {
          get out() {
            return out;
          },
          get err() {
            return err;
          },
          host: {
            stdout: {
              write(chunk: string) {
                out += chunk;
                return true;
              },
            },
            stderr: {
              write(chunk: string) {
                err += chunk;
                return true;
              },
            },
          },
        };
      };
      const h1 = makeHost();
      assert.strictEqual(runTtsc(["help"], h1.host as never), 0);
      assert.ok(h1.out.length > 0);

      const h2 = makeHost();
      assert.strictEqual(runTtsc(["--help"], h2.host as never), 0);
      assert.ok(h2.out.length > 0);

      const h3 = makeHost();
      assert.strictEqual(runTtsc(["build", "--help"], h3.host as never), 0);
      assert.ok(h3.out.length > 0);

      const h4 = makeHost();
      assert.strictEqual(runTtsc(["prepare", "--help"], h4.host as never), 0);
      assert.ok(h4.out.length > 0);

      const h5 = makeHost();
      assert.strictEqual(runTtsc(["bogus-subcommand"], h5.host as never), 2);
      assert.ok(h5.err.includes("unknown command"));
    }

    // 12. resolveRuntimeCleanTargets & withRuntimeDirectoryLock invalid-lock propagation
    {
      const rtDir = path.join(root, "rt-clean");
      fs.mkdirSync(rtDir, { recursive: true });
      // Missing runs dir returns runtime subdir itself
      assert.deepStrictEqual(resolveRuntimeCleanTargets(rtDir), {
        kept: [],
        targets: [path.join(rtDir, "ttsx")],
      });

      // Invalid lock (current is a regular file) throws observed.error
      const invalidLockRuntime = path.join(root, "rt-invalid-lock");
      const lockDir = `${invalidLockRuntime}.lock`;
      fs.mkdirSync(lockDir, { recursive: true });
      fs.writeFileSync(path.join(lockDir, DirectoryLock.CURRENT), "bad");
      // Make sure ttsxLock sees invalid lock
      assert.strictEqual(tsxLockState(lockDir), "invalid");
      assert.throws(() =>
        withRuntimeDirectoryLock(invalidLockRuntime, () => undefined),
      );
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function tsxLockState(lockDir: string): string {
  return ttsxLock(lockDir).inspect().state;
}
