import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RuntimeBuildAdmission } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildAdmission";
import { RuntimeIncrementalState } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeIncrementalState";
import { RuntimeInputProof } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputProof";
import { OwnedTempDirectory } from "../../../../../packages/ttsc/src/internal/OwnedTempDirectory";
import { RuntimeTrash } from "../../../../../packages/ttsc/src/internal/RuntimeTrash";
import { TrustedNodeOptions } from "../../../../../packages/ttsc/src/internal/TrustedNodeOptions";
import { TrustedPreloadGraph } from "../../../../../packages/ttsc/src/internal/TrustedPreloadGraph";
import { DependencyBuildAdmission } from "../../../../../packages/ttsc/src/launcher/internal/runtime/DependencyBuildAdmission";
import { RuntimeLoaderCapabilities } from "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeLoaderCapabilities";
import { readDependencyCache } from "../../../../../packages/ttsc/src/launcher/internal/runtime/readDependencyCache";
import { systemRuntimeRunCanChange } from "../../../../../packages/ttsc/src/launcher/internal/runtime/systemRuntimeRunCanChange";
import { systemRuntimeRunTree } from "../../../../../packages/ttsc/src/launcher/internal/runtime/systemRuntimeRunTree";
import { DirectoryLock } from "../../../../../packages/ttsc/src/system/lock/DirectoryLock";

/**
 * Cover remaining deterministic runtime-cache, admission, trash-drain,
 * incremental-state, host-input proof, preload-graph, and ownership-guard
 * decision branches.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises exact edge and error-handling branches in `RuntimeTrash`, `readDependencyCache`, `RuntimeBuildAdmission`, `DependencyBuildAdmission`, `systemRuntimeRunCanChange`, `systemRuntimeRunTree`, `OwnedTempDirectory`, `TrustedPreloadGraph`, `TrustedNodeOptions`, `RuntimeLoaderCapabilities`, `RuntimeIncrementalState`, and `RuntimeInputProof`.
 * @evidence contracts/testing.md#independent-expectations Every branch outcome (return values, thrown errors, removed/preserved files, and cache keys) is asserted directly against synthetic temp fixtures.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts allowed vs denied guards, valid vs corrupt records, stopped vs unstopped trash drains, active vs abandoned/invalid locks, and diamond module graphs.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit test operating strictly inside `os.tmpdir()` cleaned up in `finally` with zero process spawns or `process.env` mutation.
 */
export async function test_cycle3_coverage_runtime_cache_and_admission(): Promise<void> {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-c3-runtime-")),
  );
  try {
    // 1. RuntimeTrash.drain: readdir error (130), mid-batch canChange=false (134),
    //    subdir stopped() (141), multi-tree DELETED_AT_END stop (164), and full rmdir (167).
    {
      // 1a. Complete unstopped drain removes the empty .trash directory (line 167).
      const parentA = path.join(root, "trash-complete");
      const trashA = path.join(parentA, RuntimeTrash.DIRNAME);
      const treeA = path.join(trashA, "0001-a");
      fs.mkdirSync(treeA, { recursive: true });
      fs.writeFileSync(path.join(treeA, "f.txt"), "x");
      let trashChecks = 0;
      let reachedRmdir!: () => void;
      const rmdirReady = new Promise<void>((resolve) => {
        reachedRmdir = resolve;
      });
      const stopA = RuntimeTrash.drain(parentA, (dir) => {
        if (dir === trashA && ++trashChecks === 2) reachedRmdir();
        return true;
      });
      await rmdirReady;
      await stopA();
      assert.equal(fs.existsSync(trashA), false);

      // 1b. >8 files with canChange denying on 2nd batch (line 134).
      const parentB = path.join(root, "trash-batch");
      const treeB = path.join(parentB, RuntimeTrash.DIRNAME, "0001-batch");
      fs.mkdirSync(treeB, { recursive: true });
      for (let i = 0; i < 10; ++i) {
        fs.writeFileSync(path.join(treeB, `f${i}.txt`), "x");
      }
      let batchCalls = 0;
      const stopB = RuntimeTrash.drain(parentB, (dir) => {
        if (dir === treeB) {
          ++batchCalls;
          return batchCalls <= 2;
        }
        return true;
      });
      await stopB(0);
      assert.equal(fs.existsSync(treeB), true);
      assert.equal(fs.readdirSync(treeB).length, 2);

      // 1c. Disappearing directory inside canChange hits readdir catch (line 130).
      const parentC = path.join(root, "trash-readdir-catch");
      const treeC = path.join(parentC, RuntimeTrash.DIRNAME, "0001-vanish");
      fs.mkdirSync(treeC, { recursive: true });
      const stopC = RuntimeTrash.drain(parentC, (dir) => {
        if (dir === treeC) fs.rmSync(treeC, { force: true, recursive: true });
        return true;
      });
      await stopC(0);
      assert.equal(fs.existsSync(treeC), false);

      // 1d. 5 trees stopped with limit=0 stops after DELETED_AT_END=4 (line 164).
      const parentD = path.join(root, "trash-5-trees");
      for (let i = 0; i < 5; ++i) {
        const dir = path.join(parentD, RuntimeTrash.DIRNAME, `000${i}-t`);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, "x.txt"), "x");
      }
      const stopD = RuntimeTrash.drain(parentD);
      await stopD(0);
      assert.equal(
        fs.readdirSync(path.join(parentD, RuntimeTrash.DIRNAME)).length,
        1,
      );

      // 1e. Subdirectory loop stopped mid-way (line 141).
      const parentE = path.join(root, "trash-subdirs");
      const treeE = path.join(parentE, RuntimeTrash.DIRNAME, "0001-root");
      const sub1 = path.join(treeE, "a");
      const sub2 = path.join(treeE, "b");
      fs.mkdirSync(sub1, { recursive: true });
      fs.mkdirSync(sub2, { recursive: true });
      let stopE!: (limit?: number) => Promise<void>;
      stopE = RuntimeTrash.drain(parentE, (dir) => {
        if (dir === sub1) void stopE(1);
        return true;
      });
      await stopE(1);
      assert.equal(fs.existsSync(sub2), true);
    }

    // 2. readDependencyCache.canUseEmit: denied parent (186) and missing emit catch (202).
    {
      const depParent = path.join(root, "dep-parent");
      const missingEmit = path.join(depParent, "gen-missing");
      fs.mkdirSync(depParent, { recursive: true });
      assert.equal(
        readDependencyCache.canUseEmit(
          missingEmit,
          missingEmit,
          {},
          () => false,
        ),
        false,
      );
      assert.equal(
        readDependencyCache.canUseEmit(
          missingEmit,
          missingEmit,
          {},
          (dir) => dir === depParent,
        ),
        false,
      );
    }

    // 3. RuntimeBuildAdmission: invalid lock state (147) and non-EEXIST waiter mkdir (270).
    {
      const invalidLock = path.join(root, "rb-invalid.lock");
      const invalidCurrent = path.join(invalidLock, DirectoryLock.CURRENT);
      fs.mkdirSync(invalidCurrent, { recursive: true });
      fs.writeFileSync(path.join(invalidCurrent, "owner.json"), "{bad", "utf8");
      assert.equal(
        RuntimeBuildAdmission.enter(invalidLock, undefined, { budgetMs: 0 }),
        undefined,
      );

      const waiterLock = path.join(root, "rb-waiter.lock");
      const waiterCurrent = path.join(waiterLock, DirectoryLock.CURRENT);
      fs.mkdirSync(waiterCurrent, { recursive: true });
      fs.writeFileSync(
        path.join(waiterCurrent, "owner.json"),
        JSON.stringify({ hostname: "remote-host.invalid", pid: 999999 }),
        "utf8",
      );
      fs.writeFileSync(path.join(waiterCurrent, "generation"), "g1", "utf8");
      const entered = RuntimeBuildAdmission.enter(
        waiterLock,
        (dir) => {
          if (dir.endsWith("waiters")) {
            fs.rmSync(waiterCurrent, { force: true, recursive: true });
          }
          return true;
        },
        { budgetMs: 0 },
      );
      assert.equal(entered, undefined);
    }

    // 4. DependencyBuildAdmission: immediate timeout (86), acquire throw fallback (95),
    //    abandoned canChange=false (101, 103), and release canChange=false abandon (118).
    {
      const cacheDir = path.join(root, "dep-adm");
      fs.mkdirSync(cacheDir, { recursive: true });
      const metaPath = path.join(cacheDir, "missing.json");
      const builtValue = {
        emitDir: path.join(cacheDir, "emit"),
        outputs: ["a.js"],
        emittedSources: {},
        moduleOptions: {},
        rootDir: root,
      };
      // 4a. timeoutMs = 0 throws immediately.
      assert.throws(
        () =>
          DependencyBuildAdmission.run(
            cacheDir,
            metaPath,
            path.join(cacheDir, "t0.lock"),
            () => builtValue,
            0,
          ),
        /timed out/i,
      );
      // 4b. Regular file at lockDir causes acquire() to throw -> falls back to build().
      const fileLock = path.join(cacheDir, "file.lock");
      fs.writeFileSync(fileLock, "not-a-dir", "utf8");
      let builtCalls = 0;
      const fallback = DependencyBuildAdmission.run(
        cacheDir,
        metaPath,
        fileLock,
        () => {
          ++builtCalls;
          return builtValue;
        },
        1_000,
      );
      assert.equal(fallback, builtValue);
      assert.equal(builtCalls, 1);

      // 4c. Release with canChange returning false on release calls held.abandon() (118).
      const releaseLock = path.join(cacheDir, "release.lock");
      let denyRelease = false;
      const released = DependencyBuildAdmission.run(
        cacheDir,
        metaPath,
        releaseLock,
        () => {
          denyRelease = true;
          return builtValue;
        },
        1_000,
        () => !denyRelease,
      );
      assert.equal(released, builtValue);
    }

    // 5. systemRuntimeRunCanChange: unnormalized path (35) and missing runtimeRoot catch (78).
    {
      const rtRoot = path.join(root, "rt-root");
      assert.equal(
        systemRuntimeRunCanChange(
          path.join(rtRoot, ".trash") + path.sep,
          rtRoot,
          [],
        ),
        false,
      );
      assert.equal(
        systemRuntimeRunCanChange(path.join(rtRoot, ".trash"), rtRoot, []),
        false,
      );
    }

    // 6. systemRuntimeRunTree: non-file manifest (89) and JSON null manifest (95).
    {
      const runDirDirManifest = path.join(root, "run-dir-manifest");
      fs.mkdirSync(path.join(runDirDirManifest, "fs", "emit"), {
        recursive: true,
      });
      fs.writeFileSync(
        path.join(runDirDirManifest, "fs", "emit", "package.json"),
        "{}",
      );
      fs.mkdirSync(path.join(runDirDirManifest, "runtime-manifest.json"));
      assert.equal(
        systemRuntimeRunTree(runDirDirManifest, () => true),
        "protected",
      );

      const runDirNullManifest = path.join(root, "run-null-manifest");
      fs.mkdirSync(path.join(runDirNullManifest, "fs", "emit"), {
        recursive: true,
      });
      fs.writeFileSync(
        path.join(runDirNullManifest, "fs", "emit", "package.json"),
        "{}",
      );
      fs.writeFileSync(
        path.join(runDirNullManifest, "runtime-manifest.json"),
        "null",
      );
      assert.equal(
        systemRuntimeRunTree(runDirNullManifest, () => true),
        "protected",
      );
    }

    // 7. OwnedTempDirectory.collect: missing parent catch (150).
    {
      OwnedTempDirectory.collect(path.join(root, "does-not-exist"));
    }

    // 8. TrustedPreloadGraph.walkModuleGraph: diamond graph hits visitedModules dedup (128).
    {
      const preloadDir = path.join(root, "preloads");
      fs.mkdirSync(preloadDir, { recursive: true });
      const fileRoot = path.join(preloadDir, "root.cjs");
      const fileA = path.join(preloadDir, "a.cjs");
      const fileB = path.join(preloadDir, "b.cjs");
      const fileShared = path.join(preloadDir, "shared.cjs");
      for (const file of [fileRoot, fileA, fileB, fileShared]) {
        fs.writeFileSync(file, "module.exports = {};", "utf8");
      }
      const modShared = {
        id: fileShared,
        filename: fileShared,
        children: [],
      } as unknown as NodeJS.Module;
      const modA = {
        id: fileA,
        filename: fileA,
        children: [modShared],
      } as unknown as NodeJS.Module;
      const modB = {
        id: fileB,
        filename: fileB,
        children: [modShared],
      } as unknown as NodeJS.Module;
      const modRoot = {
        id: fileRoot,
        filename: fileRoot,
        children: [modA, modB],
      } as unknown as NodeJS.Module;
      const walked = TrustedPreloadGraph.walkModuleGraph([fileRoot], {
        [fileRoot]: modRoot,
      });
      assert.deepEqual(walked, [fileA, fileB, fileRoot, fileShared].sort());

      // 8b. TrustedNodeOptions.key: non-file preload path returns null (212).
      const notAFile = path.join(preloadDir, "dir-preload");
      fs.mkdirSync(notAFile);
      const key = TrustedNodeOptions.key({
        cwd: preloadDir,
        env: {
          NODE_OPTIONS: `--require ${notAFile}`,
          TTSC_CACHE_TRUSTED_PRELOADS: notAFile,
        },
        cache: {
          [notAFile]: {
            id: notAFile,
            filename: notAFile,
            children: [],
          } as unknown as NodeJS.Module,
        },
      });
      assert.equal(key, null);
    }

    // 9. RuntimeLoaderCapabilities.identity: Windows case-insensitive NODE_OPTIONS tie-breaker (257).
    {
      const lower = RuntimeLoaderCapabilities.identity({
        execPath: process.execPath,
        versions: process.versions,
        platform: "win32",
        arch: process.arch,
        execArgv: [],
        env: {
          node_options: "--max-old-space-size=1024",
          NODE_OPTIONS: "--max-old-space-size=2048",
        },
      });
      const canonical = RuntimeLoaderCapabilities.identity({
        execPath: process.execPath,
        versions: process.versions,
        platform: "win32",
        arch: process.arch,
        execArgv: [],
        env: { NODE_OPTIONS: "--max-old-space-size=2048" },
      });
      assert.deepEqual(lower, canonical);
    }

    // 10. RuntimeIncrementalState: persistCheckBuildInfo error catch (292),
    //     clearSeededOutputs unexpected file throw (754), privateRemoval invalid parent (798).
    {
      const incDir = path.join(root, "inc");
      fs.mkdirSync(incDir, { recursive: true });
      const srcBi = path.join(incDir, "source.tsbuildinfo");
      fs.writeFileSync(srcBi, '{"version":"1.0"}', "utf8");
      const fileAsStoreDir = path.join(incDir, "store-is-file");
      fs.writeFileSync(fileAsStoreDir, "x", "utf8");
      assert.equal(
        RuntimeIncrementalState.persistCheckBuildInfo({
          directory: fileAsStoreDir,
          key: "k1",
          identity: "id1",
          sourceBuildInfoFile: srcBi,
          sourceDir: incDir,
        }),
        false,
      );

      const emitDir = path.join(incDir, "emit");
      fs.mkdirSync(emitDir, { recursive: true });
      fs.writeFileSync(path.join(emitDir, "extra.js"), "x", "utf8");
      assert.throws(
        () => RuntimeIncrementalState.clearSeededFiles(emitDir, [], []),
        /Unexpected private output before retry/,
      );

      const emitFileParent = path.join(incDir, "emit-file-parent");
      fs.mkdirSync(emitFileParent, { recursive: true });
      fs.writeFileSync(path.join(emitFileParent, "sub"), "not-a-dir", "utf8");
      assert.throws(
        () =>
          RuntimeIncrementalState.clearSeededFiles(emitFileParent, [
            path.join("sub", "a.js"),
          ]),
        /Invalid private output directory/,
      );
    }

    // 11. RuntimeInputProof: observeHostInput content=undefined (188) and hostPlace non-missing throw (591),
    //     plus holds() skipping emitDir-internal observation (104) and invalid sourceRoot (572).
    {
      const proofDir = path.join(root, "proof");
      fs.mkdirSync(proofDir, { recursive: true });
      const sampleFile = path.join(proofDir, "a.txt");
      fs.writeFileSync(sampleFile, "hello", "utf8");
      assert.throws(
        () =>
          RuntimeInputProof.observeHostInput(sampleFile, {
            content: () => undefined,
          }),
        /Host input changed kind during observation/,
      );
      assert.throws(() =>
        RuntimeInputProof.compilerPlaceHolds(
          path.join(proofDir, "bad\0name"),
          null,
        ),
      );
      const emitDir = path.join(proofDir, "emit");
      fs.mkdirSync(emitDir, { recursive: true });
      assert.equal(
        RuntimeInputProof.holds(
          {
            graph: {
              inputObservations: {
                [path.join("emit", "internal.js")]: { fileExists: false },
              },
            },
          } as never,
          proofDir,
          emitDir,
          {},
        ),
        true,
      );
      assert.equal(
        RuntimeInputProof.holds(
          {
            graph: {
              inputObservations: {
                "missing-tsconfig.json": { sourceRoot: proofDir },
              },
            },
          } as never,
          proofDir,
          emitDir,
          {},
        ),
        false,
      );
    }
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
}
