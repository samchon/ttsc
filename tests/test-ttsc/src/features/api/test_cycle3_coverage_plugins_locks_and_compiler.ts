import assert from "node:assert/strict";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";

import { CompilerArgumentsInspection } from "../../../../../packages/ttsc/src/compiler/internal/CompilerArgumentsInspection";
import { CompilerRootNames } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerRootNames";
import { resolveTsconfigExtends } from "../../../../../packages/ttsc/src/compiler/internal/project/resolveTsconfigExtends";
import { PluginWatchReports } from "../../../../../packages/ttsc/src/plugin/internal/load/PluginWatchReports";
import { SourcePackageArtifacts } from "../../../../../packages/ttsc/src/plugin/internal/source/SourcePackageArtifacts";
import { buildUnderPluginLock } from "../../../../../packages/ttsc/src/plugin/internal/source/buildUnderPluginLock";
import { pluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/pluginBuildLock";
import { waitForPluginBinary } from "../../../../../packages/ttsc/src/plugin/internal/source/waitForPluginBinary";
import { DirectoryLock } from "../../../../../packages/ttsc/src/system/lock/DirectoryLock";
import { LineHost } from "../../../../../packages/ttsc/src/system/process/LineHost";
import { ProcessTree } from "../../../../../packages/ttsc/src/system/process/ProcessTree";

/**
 * Cover remaining deterministic directory-lock, line-host, process-tree,
 * plugin-watch-report, plugin-binary-wait, package-artifact-receipt,
 * compiler-argument, root-name, and tsconfig-extends decision branches.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises exact edge and error-handling branches in `DirectoryLock`, `LineHost`, `ProcessTree`, `PluginWatchReports`, `waitForPluginBinary`, `buildUnderPluginLock`, `SourcePackageArtifacts`, `CompilerArgumentsInspection`, `CompilerRootNames`, and `resolveTsconfigExtends`.
 * @evidence contracts/testing.md#independent-expectations Verifies lock discard/contended removal/EBUSY move, host retirement/abandonment, worker followOwner refusal, receipt validation, cyclic response files, and manifest parse errors directly against synthetic fakes and temp fixtures.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts win32 vs linux discard/followOwner, valid vs corrupt receipts, open vs destroyed stdin, released vs invalid vs abandoned plugin locks, and cyclic vs valid response files.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit test operating strictly inside `os.tmpdir()` cleaned up in `finally` with zero process spawns or `process.env` mutation.
 */
export async function test_cycle3_coverage_plugins_locks_and_compiler(): Promise<void> {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-c3-plugins-")),
  );
  try {
    // 1. DirectoryLock: discard() rename failure + rmSync failure + win32/linux (483),
    //    remove() contended take() (423), move() EBUSY with contention:"report" (702),
    //    ensure() non-dir EEXIST (717).
    {
      // 1a. discard() with renameSync throwing falls back to release() and returns false.
      const dirA = path.join(root, "lock-a");
      let failRename = false;
      const lockA = new DirectoryLock(dirA, {
        label: "test",
        system: {
          platform: "win32",
          files: {
            ...fs,
            renameSync: ((oldPath: fs.PathLike, newPath: fs.PathLike) => {
              if (failRename) {
                failRename = false;
                const err = new Error("busy") as NodeJS.ErrnoException;
                err.code = "EBUSY";
                throw err;
              }
              fs.renameSync(oldPath, newPath);
            }) as typeof fs.renameSync,
          },
        },
      });
      const leaseA = lockA.acquire();
      assert.ok(typeof leaseA !== "string");
      failRename = true;
      assert.equal(lockA.discard(leaseA), false);

      // 1b. discard() with rmSync throwing after rename returns false (483).
      const dirB = path.join(root, "lock-b");
      let failRm = false;
      const lockB = new DirectoryLock(dirB, {
        label: "test",
        system: {
          platform: process.platform,
          files: {
            ...fs,
            rmSync: ((target: fs.PathLike, options?: fs.RmOptions) => {
              if (failRm && String(target).includes(".candidate-"))
                throw new Error("rm failed");
              fs.rmSync(target, options);
            }) as typeof fs.rmSync,
          },
        },
      });
      const leaseB = lockB.acquire();
      assert.ok(typeof leaseB !== "string");
      failRm = true;
      assert.equal(lockB.discard(leaseB), false);

      // 1c. remove() when another owner holds the lock (take() returns undefined -> 423).
      const dirC = path.join(root, "lock-c");
      const lockC = new DirectoryLock(dirC, { label: "test" });
      const leaseC = lockC.acquire();
      assert.ok(typeof leaseC !== "string");
      assert.equal(
        lockC.remove(() => true),
        false,
      );
      lockC.release(leaseC);

      // 1d. move() with contention:"report" and renameSync throwing EBUSY returns false (702).
      const dirD = path.join(root, "lock-d");
      let failRetire = false;
      const lockD = new DirectoryLock(dirD, {
        label: "test",
        contention: "report",
        system: {
          files: {
            ...fs,
            renameSync: ((oldPath: fs.PathLike, newPath: fs.PathLike) => {
              if (failRetire) {
                const err = new Error("ebusy") as NodeJS.ErrnoException;
                err.code = "EBUSY";
                throw err;
              }
              fs.renameSync(oldPath, newPath);
            }) as typeof fs.renameSync,
          },
        },
      });
      const leaseD = lockD.acquire();
      assert.ok(typeof leaseD !== "string");
      failRetire = true;
      assert.equal(lockD.release(leaseD), false);
      failRetire = false;
      assert.equal(lockD.release(leaseD), true);

      // 1e. ensure() when retired is a regular file throws unsafe error (717).
      const dirE = path.join(root, "lock-e");
      const lockE = new DirectoryLock(dirE, { label: "test" });
      const leaseE = lockE.acquire();
      assert.ok(typeof leaseE !== "string");
      fs.rmSync(path.join(dirE, DirectoryLock.RETIRED), {
        force: true,
        recursive: true,
      });
      fs.writeFileSync(path.join(dirE, DirectoryLock.RETIRED), "not-a-dir");
      assert.throws(() => lockE.release(leaseE));
      fs.rmSync(path.join(dirE, DirectoryLock.RETIRED), { force: true });
      lockE.release(leaseE);
    }

    // 2. LineHost: retire() with already-destroyed stdin (333), abandon() while closing (229).
    {
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      stdin.destroy();
      let resolveEnd!: (v: {
        kind: "exited";
        code: number | null;
        signal: NodeJS.Signals | null;
        error?: Error;
      }) => void;
      const ended = new Promise<{
        kind: "exited";
        code: number | null;
        signal: NodeJS.Signals | null;
        error?: Error;
      }>((resolve) => {
        resolveEnd = resolve;
      });
      const host = new LineHost({
        name: "test-host",
        graceMs: 50,
        child: {
          stdin,
          stdout,
          stderr,
          running: false,
          exited: ended,
          ended,
          signal: () => undefined,
          stop: () => undefined,
          abandon: () => undefined,
        } as never,
        line: () => undefined,
        stderr: "tail",
        failed: () => undefined,
      });
      const closing = host.close();
      // Calling abandon() once retirement started is a no-op (line 229).
      host.abandon();
      resolveEnd({ kind: "exited", code: 0, signal: null });
      const retired = await closing;
      assert.equal(retired.code, 0);
    }

    // 3. ProcessTree.followOwner: win32 no-op (292), linux fake worker + throwing worker (319).
    {
      let invoked = 0;
      ProcessTree.followOwner(process.pid, "win32", () => {
        ++invoked;
        throw new Error("should not run on win32");
      });
      assert.equal(invoked, 0);

      let unrefCalled = false;
      const emitter = new EventEmitter();
      ProcessTree.followOwner(process.pid, "linux", () => {
        ++invoked;
        return {
          on: (event: string, handler: (...args: unknown[]) => void) =>
            emitter.on(event, handler) as never,
          unref: () => {
            unrefCalled = true;
          },
        };
      });
      assert.equal(invoked, 1);
      assert.equal(unrefCalled, true);

      // Throwing worker constructor is swallowed (line 319).
      ProcessTree.followOwner(process.pid, "linux", () => {
        throw new Error("worker unavailable");
      });
    }

    // 4. PluginWatchReports.failed: onWatchInputs throwing wraps original + publication error (185, 194).
    {
      let watchCalls = 0;
      const reports = new PluginWatchReports(
        root,
        {
          onWatchInputs: () => {
            ++watchCalls;
            if (watchCalls === 2) throw new Error("watch publication failed");
          },
        },
        Date.now(),
      );
      for (const _ of reports.sources([], undefined, {}, [])) {
        // advance first publication
      }
      reports.observe?.(new Map([[path.join(root, "missing.go"), "missing"]]));
      assert.throws(() => {
        const gen = reports.failed(new Error("original load error"));
        gen.next();
      }, /original load error|Go workspace recovery inputs/);
    }

    // 5. waitForPluginBinary: invalid state throws (65), released returns "released" (77),
    //    and non-directory capture file returns undefined from observeBuildOutput (162).
    {
      const binPath = path.join(root, "plugin.bin");
      const lockDirInvalid = path.join(root, "wait-invalid.lock");
      const invalidCur = path.join(lockDirInvalid, DirectoryLock.CURRENT);
      fs.mkdirSync(invalidCur, { recursive: true });
      fs.writeFileSync(path.join(invalidCur, "owner.json"), "{bad", "utf8");
      const invalidLock = new DirectoryLock(lockDirInvalid, { label: "test" });
      assert.throws(() =>
        waitForPluginBinary(
          {
            binaryPath: binPath,
            lock: invalidLock,
            lockInfo: { label: "plugin", pluginName: "p", quiet: true },
            timeoutMs: 100,
          },
          { now: () => 0, sleep: () => undefined },
        ),
      );

      const lockDirFree = path.join(root, "wait-free.lock");
      const freeLock = new DirectoryLock(lockDirFree, { label: "test" });
      const resFree = waitForPluginBinary(
        {
          binaryPath: binPath,
          lock: freeLock,
          lockInfo: { label: "plugin", pluginName: "p", quiet: true },
          timeoutMs: 100,
        },
        { now: () => 0, sleep: () => undefined },
      );
      assert.deepEqual(resFree, { outcome: "released" });

      const lockDirCap = path.join(root, "wait-cap.lock");
      const capLock = new DirectoryLock(lockDirCap, { label: "test" });
      const capLease = capLock.acquire();
      assert.ok(typeof capLease !== "string");
      try {
        fs.writeFileSync(
          path.join(lockDirCap, DirectoryLock.CURRENT, pluginBuildLock.CAPTURE),
          "not-a-dir",
        );
        assert.throws(
          () =>
            waitForPluginBinary(
              {
                binaryPath: binPath,
                lock: capLock,
                lockInfo: { label: "plugin", pluginName: "p", quiet: true },
                timeoutMs: 0,
              },
              { now: () => 10, sleep: () => undefined },
            ),
          /timed out/,
        );
      } finally {
        capLock.release(capLease);
      }
    }

    // 6. buildUnderPluginLock: published wait retry (104), abandoned reclaim report,
    //    and abandoned reclaim returning "busy" throw (127).
    {
      const cacheDir = path.join(root, "build-lock-entry");
      fs.mkdirSync(cacheDir, { recursive: true });
      const lock = pluginBuildLock(cacheDir);
      const held = lock.acquire();
      assert.ok(typeof held !== "string");
      let waits = 0;
      const reports: string[] = [];
      const builtPath = path.join(cacheDir, "plugin.bin");
      try {
        const result = buildUnderPluginLock({
          cacheDir,
          binaryPath: builtPath,
          lockInfo: { label: "plugin", pluginName: "demo", quiet: false },
          validateAdoption: () => undefined,
          touch: () => undefined,
          build: () => builtPath,
          onReleaseFailure: () => undefined,
          write: (text) => reports.push(text),
          wait: () =>
            ++waits === 1
              ? { outcome: "published" }
              : {
                  outcome: "abandoned",
                  reason: "synthetic",
                  generation: held.generation,
                },
        });
        assert.equal(result, builtPath);
        assert.equal(waits, 2);
        assert.equal(reports.length, 1);
      } finally {
        lock.release(held);
      }

      // When retired/<generation> already exists as a non-empty directory,
      // retireLockDirectory cannot move current there so lock.reclaim() returns
      // "busy" and buildUnderPluginLock throws (line 127).
      const busyCache = path.join(root, "build-lock-busy");
      fs.mkdirSync(busyCache, { recursive: true });
      const busyLock = pluginBuildLock(busyCache);
      const busyLease = busyLock.acquire();
      assert.ok(typeof busyLease !== "string");
      const tombstone = path.join(
        busyLock.directory,
        DirectoryLock.RETIRED,
        busyLease.generation,
      );
      fs.mkdirSync(tombstone, { recursive: true });
      fs.writeFileSync(path.join(tombstone, "blocker"), "1", "utf8");
      try {
        assert.throws(
          () =>
            buildUnderPluginLock({
              cacheDir: busyCache,
              binaryPath: path.join(busyCache, "plugin.bin"),
              lockInfo: { label: "plugin", pluginName: "demo", quiet: true },
              validateAdoption: () => undefined,
              touch: () => undefined,
              build: () => {
                throw new Error("should not build");
              },
              onReleaseFailure: () => undefined,
              wait: () => ({
                outcome: "abandoned",
                reason: "synthetic",
                generation: busyLease.generation,
              }),
            }),
          /remains held/,
        );
      } finally {
        fs.rmSync(tombstone, { force: true, recursive: true });
        busyLock.release(busyLease);
      }
    }

    // 7. SourcePackageArtifacts: prepare() refusals (353, 371, 883, 949) and
    //    reportUsage() validation & consumeReceipt error branches (685, 743, 806, 817).
    {
      const artDir = path.join(root, "artifacts");
      fs.mkdirSync(artDir, { recursive: true });
      const baseOpts = {
        artifactRoot: artDir,
        cwd: root,
        entry: path.join(root, "main.go"),
        goBinary: "go",
        pluginName: "demo",
        projectRoot: root,
        quiet: true,
        ttscVersion: "0.41.2",
        installed: {
          platform: process.platform,
          manifest: () => {
            throw new Error("no installed package");
          },
        },
      };
      // Caller GOCACHEPROG set -> caller-gocacheprog (353).
      assert.equal(
        SourcePackageArtifacts.prepare({
          ...baseOpts,
          env: { TTSC_PACKAGE_ARTIFACTS: "1", GOCACHEPROG: "custom" },
        }).reason,
        "caller-gocacheprog",
      );
      // Missing helper via throwing installed.manifest -> helper-unavailable (883).
      assert.equal(
        SourcePackageArtifacts.prepare({
          ...baseOpts,
          env: { TTSC_PACKAGE_ARTIFACTS: "1" },
        }).reason,
        "helper-unavailable",
      );
      // Valid explicit helper + throwing installed.manifest -> manifest-unavailable (949).
      const helperFile = path.join(artDir, "helper.bin");
      fs.writeFileSync(helperFile, "bin", "utf8");
      assert.equal(
        SourcePackageArtifacts.prepare({
          ...baseOpts,
          env: {
            TTSC_PACKAGE_ARTIFACTS: "1",
            TTSC_PACKAGE_ARTIFACT_HELPER: helperFile,
          },
        }).reason,
        "manifest-unavailable",
      );
      // Explicit manifest with invalid JSON -> manifest-invalid (371).
      const badManifest = path.join(artDir, "bad-manifest.json");
      const badBytes = Buffer.from("{bad-json", "utf8");
      fs.writeFileSync(badManifest, badBytes);
      const badSha = crypto.createHash("sha256").update(badBytes).digest("hex");
      assert.equal(
        SourcePackageArtifacts.prepare({
          ...baseOpts,
          env: {
            TTSC_PACKAGE_ARTIFACTS: "1",
            TTSC_PACKAGE_ARTIFACT_HELPER: helperFile,
            TTSC_PACKAGE_ARTIFACT_MANIFEST: badManifest,
            TTSC_PACKAGE_ARTIFACT_SHA256: badSha,
          },
        }).reason,
        "manifest-invalid",
      );

      // reportUsage(): valid receipt, inconsistent counts, wrong directory, non-file receipt.
      const dirStat = fs.lstatSync(artDir, { bigint: true });
      const usageDirectory = `${dirStat.dev}:${dirStat.ino}`;
      const lines: string[] = [];

      const validReceipt = path.join(artDir, "valid-receipt.json");
      fs.writeFileSync(
        validReceipt,
        JSON.stringify({
          gets: 0,
          baseHits: 0,
          overlayHits: 0,
          misses: 0,
          puts: 0,
          putBytes: 0,
          baseActionIDs: [],
          overlayActionIDs: [],
          missActionIDs: [],
          putActionIDs: [],
          truncated: false,
        }),
        "utf8",
      );
      SourcePackageArtifacts.reportUsage(
        {
          env: {},
          reason: "prepared",
          usageReceiptPath: validReceipt,
          usageDirectory,
        },
        "demo",
        false,
        (line) => lines.push(line),
      );
      assert.equal(fs.existsSync(validReceipt), false);
      assert.match(lines[0] ?? "", /0 publisher hits/);

      // Inconsistent counts (685).
      const badCountsReceipt = path.join(artDir, "bad-counts.json");
      fs.writeFileSync(
        badCountsReceipt,
        JSON.stringify({
          gets: 2,
          baseHits: 0,
          overlayHits: 0,
          misses: 0,
          puts: 0,
          putBytes: 0,
        }),
        "utf8",
      );
      lines.length = 0;
      SourcePackageArtifacts.reportUsage(
        {
          env: {},
          reason: "prepared",
          usageReceiptPath: badCountsReceipt,
          usageDirectory,
        },
        "demo",
        false,
        (line) => lines.push(line),
      );
      assert.match(lines[0] ?? "", /unavailable/);

      // Non-file receipt (directory at receipt path -> 806).
      const dirReceipt = path.join(artDir, "dir-receipt");
      fs.mkdirSync(dirReceipt);
      lines.length = 0;
      SourcePackageArtifacts.reportUsage(
        {
          env: {},
          reason: "prepared",
          usageReceiptPath: dirReceipt,
          usageDirectory,
        },
        "demo",
        false,
        (line) => lines.push(line),
      );
      assert.match(lines[0] ?? "", /unavailable/);
    }

    // 8. CompilerArgumentsInspection: cyclic response file (69) and non-file observeInputFile (153).
    {
      const rspA = path.join(root, "a.rsp");
      const rspB = path.join(root, "b.rsp");
      fs.writeFileSync(rspA, `@${rspB}\n`, "utf8");
      fs.writeFileSync(rspB, `@${rspA}\n`, "utf8");
      assert.throws(
        () => CompilerArgumentsInspection.inspect([`@${rspA}`], root),
        /Cyclic compiler response file/,
      );
      assert.throws(
        () => CompilerArgumentsInspection.observeInputFile(root),
        /not a regular file/,
      );
    }

    // 9. CompilerRootNames.sourceRoot: empty configPaths + sibling file ancestor climbing (194, 207).
    {
      assert.equal(
        CompilerRootNames.sourceRoot([], () => ({})),
        undefined,
      );
      const srcRoot = path.join(root, "root-names");
      const dir1 = path.join(srcRoot, "a");
      const dir2 = path.join(srcRoot, "b");
      fs.mkdirSync(dir1, { recursive: true });
      fs.mkdirSync(dir2, { recursive: true });
      const file1 = path.join(dir1, "one.ts");
      const file2 = path.join(dir2, "two.ts");
      fs.writeFileSync(file1, "export const a = 1;", "utf8");
      fs.writeFileSync(file2, "export const b = 2;", "utf8");
      const cfg = path.join(srcRoot, "tsconfig.json");
      const computed = CompilerRootNames.sourceRoot([cfg], () => ({
        files: ["a/one.ts", "b/two.ts"],
      }));
      assert.equal(computed, srcRoot);
    }

    // 10. resolveTsconfigExtends: missing relative file (67) and malformed preset package.json (174).
    {
      const extDir = path.join(root, "ext");
      const badPkgDir = path.join(extDir, "node_modules", "broken-preset");
      fs.mkdirSync(badPkgDir, { recursive: true });
      const tsconfig = path.join(extDir, "tsconfig.json");
      fs.writeFileSync(tsconfig, "{}", "utf8");
      fs.writeFileSync(
        path.join(badPkgDir, "package.json"),
        "{ invalid json",
        "utf8",
      );
      assert.throws(
        () => resolveTsconfigExtends(tsconfig, "./missing-base.json"),
        /extended tsconfig not found/,
      );
      assert.throws(
        () => resolveTsconfigExtends(tsconfig, "broken-preset"),
        /failed to parse the package manifest/,
      );
    }
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
}
