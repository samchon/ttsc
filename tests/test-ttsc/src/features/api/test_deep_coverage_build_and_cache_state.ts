import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RuntimeBuildAdmission } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildAdmission";
import { RuntimeIncrementalState } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeIncrementalState";
import { RuntimeInputContents } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputContents";
import { RuntimeInputProof } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputProof";
import { WatchBuildInfo } from "../../../../../packages/ttsc/src/compiler/internal/build/WatchBuildInfo";
import { captureProcessOutput } from "../../../../../packages/ttsc/src/compiler/internal/captureProcessOutput";
import { compilerInputTextHash } from "../../../../../packages/ttsc/src/compiler/internal/input/compilerInputTextHash";
import { ProjectRootFiles } from "../../../../../packages/ttsc/src/compiler/internal/project/ProjectRootFiles";
import { createFilesystemPathIdentityContext } from "../../../../../packages/ttsc/src/internal/pathIdentity/createFilesystemPathIdentityContext";
import { ttsxLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/ttsxLock";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import type { DirectoryLock } from "../../../../../packages/ttsc/src/system/lock/DirectoryLock";

/**
 * Exercise edge-case decision branches across build-cache, incremental-state,
 * input-proof, input-contents, admission-lock, process-output capture,
 * watch-build-info, and project-root-files modules using purely synthetic
 * fixtures and temp directories.
 *
 * @evidence contracts/testing.md#behavioral-verification Verifies incremental build-info persistence/relocation/verification/cleanup, host/compiler input proof replay and refusal, admission lock wait/abandon/reentry boundaries, process output capture lifecycle, watch build-info recovery, input-contents projection checks, and root-file lookup helpers through their exported APIs.
 * @evidence contracts/testing.md#independent-expectations Every expected digest, relocated path, error message, admission outcome, and boolean is computed directly from the synthetic fixture rather than from the production implementation.
 * @evidence contracts/testing.md#distinguishing-cases Covers both valid reuse and every invalidation/refusal boundary (corrupt build-info, pending/duplicate build-info IDs, unexpected private outputs, changed host inputs, missing directories, blocked admission boundaries, disposed capture reads, and deleted watch build-info directories).
 * @evidence contracts/testing.md#execution-ownership All temporary directories and locks live strictly inside `os.tmpdir()` and are released/removed in `finally` with zero real child-process spawns or `process.env` mutations.
 */
export function test_deep_coverage_build_and_cache_state(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-deep-cov-b-"));
  try {
    // 1. RuntimeIncrementalState: persistCheckBuildInfo, seedCheckOnlyBuildInfo, relocateBuildInfo, verifyCarriedOutputs, clearSeededFiles
    {
      const stateDir = path.join(root, "inc-state");
      const srcDir = path.join(root, "inc-src");
      const targetDir = path.join(root, "inc-target");
      fs.mkdirSync(srcDir, { recursive: true });
      fs.mkdirSync(targetDir, { recursive: true });
      const srcBuildInfo = path.join(srcDir, ".ttsc.tsbuildinfo");
      const sampleBuildInfo = JSON.stringify({
        version: "7.0.0",
        fileNames: ["./a.ts", "lib.es5.d.ts", "../inc-target"],
        fileInfos: ["v1", "v2", "v3"],
        options: {
          rootDir: ".",
          outDir: "./dist",
          declarationDir: "./types",
          typeRoots: ["./node_modules/@types"],
          rootDirs: ["./a", "./b"],
        },
      });
      fs.writeFileSync(srcBuildInfo, sampleBuildInfo, "utf8");

      // canChange refusal & missing file
      assert.strictEqual(
        RuntimeIncrementalState.persistCheckBuildInfo({
          directory: stateDir,
          key: "k1",
          identity: "id1",
          sourceBuildInfoFile: srcBuildInfo,
          sourceDir: srcDir,
          canChange: () => false,
        }),
        false,
      );
      assert.strictEqual(
        RuntimeIncrementalState.persistCheckBuildInfo({
          directory: stateDir,
          key: "k1",
          identity: "id1",
          sourceBuildInfoFile: path.join(srcDir, "missing.tsbuildinfo"),
          sourceDir: srcDir,
        }),
        false,
      );

      // Valid persist + seedCheckOnlyBuildInfo canChange refusal + valid seed
      assert.strictEqual(
        RuntimeIncrementalState.persistCheckBuildInfo({
          directory: stateDir,
          key: "k1",
          identity: "id1",
          sourceBuildInfoFile: srcBuildInfo,
          sourceDir: srcDir,
        }),
        true,
      );
      assert.strictEqual(
        RuntimeIncrementalState.seedCheckOnlyBuildInfo({
          directory: stateDir,
          key: "k1",
          identity: "id1",
          targetDir,
          canChange: () => false,
        }),
        false,
      );
      assert.strictEqual(
        RuntimeIncrementalState.seedCheckOnlyBuildInfo({
          directory: stateDir,
          key: "k1",
          candidateKeys: ["missing-key", "k1"],
          identity: "id1",
          targetDir,
        }),
        true,
      );
      const seededText = fs.readFileSync(
        path.join(targetDir, ".ttsc.tsbuildinfo"),
        "utf8",
      );
      const seededJson = JSON.parse(seededText) as {
        fileNames: string[];
        options: { outDir: string };
      };
      assert.strictEqual(seededJson.fileNames[1], "lib.es5.d.ts");
      assert.strictEqual(seededJson.fileNames[2], ".");
      assert.ok(seededJson.options.outDir.includes("inc-src"));

      // relocateBuildInfo edge cases: same dir, non-JSON, array JSON
      assert.strictEqual(
        RuntimeIncrementalState.relocateBuildInfo(
          sampleBuildInfo,
          srcDir,
          srcDir,
        ),
        sampleBuildInfo,
      );
      assert.strictEqual(
        RuntimeIncrementalState.relocateBuildInfo(
          "not json",
          srcDir,
          targetDir,
        ),
        "not json",
      );
      assert.strictEqual(
        RuntimeIncrementalState.relocateBuildInfo("[1,2]", srcDir, targetDir),
        "[1,2]",
      );

      // verifyCarriedOutputs edge cases
      const emitDir = path.join(root, "emit-verify");
      fs.mkdirSync(emitDir, { recursive: true });
      const srcFile = path.join(root, "entry.ts");
      fs.writeFileSync(srcFile, "export const v = 1;\n");
      const outJs = path.join(emitDir, "entry.js");
      fs.writeFileSync(outJs, "export const v = 1;\n");
      const biFile = path.join(emitDir, ".ttsc.tsbuildinfo");

      const makeSeed = () => ({
        previousEmitDir: emitDir,
        emittedSources: { [outJs]: [srcFile] },
        seededFiles: ["entry.js", ".ttsc.tsbuildinfo"],
        buildInfoFile: biFile,
      });

      // 1a. Failed checked build clears seeded outputs while keeping build info
      fs.writeFileSync(biFile, "{}", "utf8");
      const failedChecked = RuntimeIncrementalState.verifyCarriedOutputs({
        emitDir,
        seed: makeSeed(),
        listed: [srcFile],
        written: new Set(),
        predictOutputs: () => [outJs],
        status: 1,
        skipDiagnosticsCheck: false,
      });
      assert.strictEqual(failedChecked.ok, true);
      assert.strictEqual(fs.existsSync(outJs), false);
      assert.strictEqual(fs.existsSync(biFile), true);

      // Restore outJs for remaining verifyCarriedOutputs cases
      fs.writeFileSync(outJs, "export const v = 1;\n");

      // 1b. Corrupt/invalid buildInfo -> unavailable
      for (const badBi of [
        "not-json",
        "[]",
        JSON.stringify({ version: "", fileNames: [], fileInfos: [] }),
        JSON.stringify({
          version: "7",
          fileNames: [srcFile],
          fileInfos: ["v1"],
          affectedFilesPendingEmit: "bad",
        }),
        JSON.stringify({
          version: "7",
          fileNames: [srcFile],
          fileInfos: ["v1"],
          affectedFilesPendingEmit: [[1, 2, 3]],
        }),
        JSON.stringify({
          version: "7",
          fileNames: [srcFile],
          fileInfos: ["v1"],
          affectedFilesPendingEmit: [99],
        }),
        JSON.stringify({
          version: "7",
          fileNames: [srcFile],
          fileInfos: ["v1"],
          changeFileSet: "bad",
        }),
        JSON.stringify({
          version: "7",
          fileNames: [srcFile],
          fileInfos: ["v1"],
          changeFileSet: [99],
        }),
      ]) {
        fs.writeFileSync(biFile, badBi, "utf8");
        const res = RuntimeIncrementalState.verifyCarriedOutputs({
          emitDir,
          seed: makeSeed(),
          listed: [srcFile],
          written: new Set(),
          predictOutputs: () => [outJs],
          status: 0,
          skipDiagnosticsCheck: false,
        });
        assert.strictEqual(res.ok, false);
      }

      // 1c. Duplicate fileNames entries pointing to same physical source
      const physicalSrc = fs.realpathSync.native(srcFile);
      fs.writeFileSync(
        biFile,
        JSON.stringify({
          version: "7",
          fileNames: [physicalSrc, path.relative(emitDir, physicalSrc)],
          fileInfos: ["v1", "v1"],
        }),
        "utf8",
      );
      const dupRes = RuntimeIncrementalState.verifyCarriedOutputs({
        emitDir,
        seed: {
          previousEmitDir: emitDir,
          emittedSources: { [outJs]: [physicalSrc] },
          seededFiles: ["entry.js", ".ttsc.tsbuildinfo"],
          buildInfoFile: biFile,
        },
        listed: [physicalSrc],
        written: new Set(),
        predictOutputs: () => [outJs],
        status: 0,
        skipDiagnosticsCheck: false,
      });
      assert.strictEqual(dupRes.ok, true);

      // 1d. clearSeededFiles throws on unexpected leftover file before retry
      const retryDir = path.join(root, "retry-emit");
      fs.mkdirSync(retryDir, { recursive: true });
      fs.writeFileSync(path.join(retryDir, "expected.js"), "");
      fs.writeFileSync(path.join(retryDir, "stray.js"), "");
      assert.throws(
        () =>
          RuntimeIncrementalState.clearSeededFiles(
            retryDir,
            ["expected.js"],
            new Set(),
          ),
        /Unexpected private output before retry/,
      );

      // 1e. clearSeededFiles throws when a seeded parent is a regular file
      const badParentDir = path.join(root, "bad-parent-emit");
      fs.mkdirSync(badParentDir, { recursive: true });
      fs.writeFileSync(path.join(badParentDir, "not-a-dir"), "x");
      assert.throws(
        () =>
          RuntimeIncrementalState.clearSeededFiles(badParentDir, [
            "not-a-dir/child.js",
          ]),
        /Invalid private output directory/,
      );
    }

    // 2. RuntimeInputProof: observeHostInput, replay/replaySteps, holds
    {
      const proofDir = path.join(root, "proof");
      const emitDir = path.join(proofDir, "emit");
      fs.mkdirSync(emitDir, { recursive: true });
      const fileA = path.join(proofDir, "a.ts");
      fs.writeFileSync(fileA, "export const a = 1;\n");
      const hashA = compilerInputTextHash(fs.readFileSync(fileA));
      const physicalA = fs.realpathSync.native(fileA);

      // observeHostInput: absent, directory, undefined content, moving place
      assert.deepStrictEqual(
        RuntimeInputProof.observeHostInput(path.join(proofDir, "absent.ts")),
        [null, null],
      );
      const dirObs = RuntimeInputProof.observeHostInput(proofDir);
      assert.strictEqual(dirObs[0], fs.realpathSync.native(proofDir));
      assert.strictEqual(typeof dirObs[1], "string");

      assert.throws(
        () =>
          RuntimeInputProof.observeHostInput(fileA, {
            content: () => undefined,
          }),
        /changed kind during observation/,
      );
      let placeCalls = 0;
      assert.throws(
        () =>
          RuntimeInputProof.observeHostInput(fileA, {
            place: () =>
              ++placeCalls === 1 ? physicalA : physicalA + ".moved",
          }),
        /Host input changed during observation/,
      );

      // replay & replaySteps edge cases
      const storeDir = path.join(root, "identities-store");
      const store = PluginContentIdentities.open({
        projectRoot: proofDir,
        cacheDir: storeDir,
        env: process.env,
      });
      const session = RuntimeInputContents.open(
        "proof-subject",
        store,
        RuntimeInputProof.textCodec,
      );
      try {
        // nativePredicates in compiler observations -> immediately returns file
        assert.strictEqual(
          RuntimeInputProof.replay(
            {
              [fileA]: {
                nativePredicates: [
                  {
                    version: 1,
                    kind: "file",
                    realpath: physicalA,
                    digest: "x",
                    identityStable: true,
                    scope: "cache",
                  },
                ],
              },
            },
            emitDir,
            session,
          ),
          fileA,
        );
        // realpath { ok: false } when file exists -> returns file
        assert.strictEqual(
          RuntimeInputProof.replay(
            { [fileA]: { realpath: { ok: false } } },
            emitDir,
            session,
          ),
          fileA,
        );
        // realpath { ok: true, path: different } when file missing -> returns file
        const missingFile = path.join(proofDir, "missing.ts");
        assert.strictEqual(
          RuntimeInputProof.replay(
            { [missingFile]: { realpath: { ok: true, path: fileA } } },
            emitDir,
            session,
          ),
          missingFile,
        );
        // accessibleEntries with directoryLinks on missing dir -> returns dir
        const missingDir = path.join(proofDir, "missing-dir");
        assert.strictEqual(
          RuntimeInputProof.replay(
            {
              [missingDir]: {
                accessibleEntries: { directories: [], files: [] },
                directoryLinks: [],
              },
            },
            emitDir,
            session,
          ),
          missingDir,
        );
        // sourceRoot on corrupt/missing config -> currentSourceRoot catches and mismatches
        const brokenCfg = path.join(proofDir, "broken-tsconfig.json");
        fs.writeFileSync(brokenCfg, "{ broken json");
        assert.strictEqual(
          RuntimeInputProof.replay(
            { [brokenCfg]: { sourceRoot: proofDir } },
            emitDir,
            session,
          ),
          brokenCfg,
        );
        // replaySteps with >256 entries & >1 hints exercises yield checkpoints
        const bigObs: Record<string, { fileExists: boolean }> =
          Object.create(null);
        const hints: string[] = [];
        for (let i = 0; i < 270; i++) {
          const p = path.join(proofDir, `absent-${i}.ts`);
          bigObs[p] = { fileExists: false };
          if (i < 3) hints.push(p);
        }
        const gen = RuntimeInputProof.replaySteps(
          bigObs,
          emitDir,
          session,
          hints,
        );
        let yields = 0;
        let doneResult: string | undefined;
        for (;;) {
          const step = gen.next();
          if (step.done) {
            doneResult = step.value;
            break;
          }
          yields++;
        }
        assert.strictEqual(doneResult, undefined);
        assert.ok(yields >= 1);
      } finally {
        session.close(false);
      }

      // holds() with graph.inputObservations & graph.inputHashes & nativePredicates version !== 1
      assert.strictEqual(
        RuntimeInputProof.holds(
          {
            observationsComplete: true,
            graph: {
              inputObservations: {
                "a.ts": {
                  fileExists: true,
                  readFile: { ok: true, hash: hashA },
                  realpath: { ok: true, path: physicalA },
                },
              },
              inputHashes: {
                "a.ts": hashA,
                "absent.ts": null,
              },
              inputRealpaths: {
                "a.ts": physicalA,
                "absent.ts": null,
              },
            },
          } as unknown as Parameters<typeof RuntimeInputProof.holds>[0],
          proofDir,
          emitDir,
          process.env,
          false,
        ),
        true,
      );
      assert.strictEqual(
        RuntimeInputProof.holds(
          {
            observationsComplete: true,
            graph: {
              inputObservations: {
                "a.ts": {
                  nativePredicates: [
                    {
                      version: 99,
                      kind: "file",
                      realpath: physicalA,
                      digest: "x",
                      identityStable: true,
                    },
                  ],
                },
              },
            },
          } as unknown as Parameters<typeof RuntimeInputProof.holds>[0],
          proofDir,
          emitDir,
          process.env,
          true,
        ),
        false,
      );
      // graph.inputHashes with missing place returns false
      assert.strictEqual(
        RuntimeInputProof.holds(
          {
            observationsComplete: true,
            graph: {
              inputHashes: { "a.ts": hashA },
              inputRealpaths: {},
            },
          } as unknown as Parameters<typeof RuntimeInputProof.holds>[0],
          proofDir,
          emitDir,
          process.env,
          false,
        ),
        false,
      );
    }

    // 3. RuntimeBuildAdmission: canChange refusal, re-entry HELD, waiter recording, budget expiration, abandon on release
    {
      const lockDir = path.join(root, "admission-lock");
      assert.strictEqual(
        RuntimeBuildAdmission.enter(lockDir, () => false),
        undefined,
      );
      assert.strictEqual(
        RuntimeBuildAdmission.tryEnter(lockDir, () => false),
        undefined,
      );

      let allowChange = true;
      const held = RuntimeBuildAdmission.enter(lockDir, () => allowChange);
      assert.ok(held !== undefined && held !== "retry");
      assert.strictEqual(held.waited(), false);
      // Re-entry while held returns undefined immediately
      assert.strictEqual(RuntimeBuildAdmission.enter(lockDir), undefined);
      assert.strictEqual(RuntimeBuildAdmission.tryEnter(lockDir), undefined);
      // Abandon on release when canChange becomes false
      allowChange = false;
      held.release();
      // Second release is idempotent
      held.release();

      // Another lock held by raw ttsxLock exercises wait(), recordWaiter() & budget expiry
      const lockDir2 = path.join(root, "admission-wait-lock");
      const rawLock = ttsxLock(lockDir2);
      const rawLease = rawLock.acquire();
      assert.notStrictEqual(typeof rawLease, "string");
      try {
        let pauses = 0;
        // Waiter denied by canChange on waiters dir
        const waitedDenied = RuntimeBuildAdmission.enter(
          lockDir2,
          (dir) => !dir.endsWith("waiters"),
          {
            budgetMs: 0,
            pause: () => {
              pauses++;
            },
          },
        );
        assert.strictEqual(waitedDenied, undefined);

        // Waiter allowed -> creates waiter token then expires at budgetMs: 0
        const waitedAllowed = RuntimeBuildAdmission.enter(lockDir2, undefined, {
          budgetMs: 0,
          pause: () => {
            pauses++;
          },
        });
        assert.strictEqual(waitedAllowed, undefined);
        assert.strictEqual(pauses, 0);
      } finally {
        rawLock.release(rawLease as DirectoryLock.Lease);
      }
    }

    // 4. captureProcessOutput: write/read/dispose/already-disposed & descriptor record root
    {
      const ownedDir = path.join(root, "capture-owned");
      const capture = captureProcessOutput(process.env, ownedDir);
      try {
        fs.writeSync(capture.stdoutFd, "hello-out");
        fs.writeSync(capture.stderrFd, "hello-err");
        assert.strictEqual(capture.read("stdout", "utf8"), "hello-out");
        assert.deepStrictEqual(
          capture.read("stderr", "buffer"),
          Buffer.from("hello-err"),
        );
      } finally {
        capture.dispose();
        capture.dispose();
      }
      assert.throws(
        () => capture.read("stdout", "utf8"),
        /capture already disposed/,
      );
      assert.strictEqual(fs.existsSync(ownedDir), false);

      // Descriptor record root branch
      const recordRoot = path.join(root, "record-root");
      fs.mkdirSync(path.join(recordRoot, "identities"), { recursive: true });
      const projDir = path.join(root, "cap-proj");
      fs.mkdirSync(projDir, { recursive: true });
      const recCapture = captureProcessOutput(
        {
          ...process.env,
          TTSC_PLUGIN_DESCRIPTOR_LOAD: "1",
          TTSC_PLUGIN_RECORD_ROOT: recordRoot,
        },
        undefined,
        projDir,
      );
      recCapture.dispose();
    }

    // 5. WatchBuildInfo: allocate, reuse, recover after external deletion, release
    {
      const watchProj = path.join(root, "watch-bi-proj");
      fs.mkdirSync(watchProj, { recursive: true });
      const wbi = new WatchBuildInfo();
      try {
        const first = wbi.file(watchProj, [], "emit.tsbuildinfo");
        assert.notStrictEqual(first, undefined);
        const second = wbi.file(watchProj, [], "emit.tsbuildinfo");
        assert.strictEqual(second, first);
        // Simulate external temp cleaner removing directory
        fs.rmSync(path.dirname(first!), { recursive: true, force: true });
        const recovered = wbi.file(watchProj, [], "emit.tsbuildinfo");
        assert.notStrictEqual(recovered, undefined);
        assert.notStrictEqual(recovered, first);
      } finally {
        wbi.release();
      }
    }

    // 6. RuntimeInputContents: isAbsent, settleDirectory on unstamped/missing, UnsettledInput
    {
      const contentFile = path.join(root, "content.txt");
      fs.writeFileSync(contentFile, "alpha");
      assert.strictEqual(RuntimeInputContents.isAbsent(contentFile), false);
      assert.strictEqual(
        RuntimeInputContents.isAbsent(path.join(root, "nope.txt")),
        true,
      );
      const err = new RuntimeInputContents.UnsettledInput("unsettled", true);
      assert.strictEqual(err.unreferenced, true);

      // Projection detecting mutation before projection on cached row
      const idStore = PluginContentIdentities.open({
        projectRoot: root,
        cacheDir: path.join(root, "content-id-store"),
        env: process.env,
      });
      const s1 = RuntimeInputContents.open("subj-proj", idStore);
      s1.observe([contentFile]);
      s1.settleDirectory(path.join(root, "missing-dir"), false);
      s1.settlePaths();
      s1.close(true);

      // Repeat observe in same session hits observed cache + runs projection
      const s2 = RuntimeInputContents.open("subj-proj", idStore);
      let projectedText: string | undefined;
      s2.observe([contentFile]);
      s2.observe([contentFile], {
        needs: () => true,
        take: (_file, bytes) => {
          projectedText = bytes.toString("utf8");
        },
      });
      assert.strictEqual(projectedText, "alpha");
      // Trigger mismatch before projection on cached row
      assert.throws(() => {
        s2.observe([contentFile], {
          needs: () => {
            fs.writeFileSync(contentFile, "mutated-before-proj");
            return true;
          },
          take: () => {},
        });
      }, /Compiler input changed before projection/);
      s2.close(false);
    }

    // 7. ProjectRootFiles: changedAt missing/present & lists exact/alias lookup
    {
      const existing = path.join(root, "root-entry.ts");
      fs.writeFileSync(existing, "export {};\n");
      assert.strictEqual(
        ProjectRootFiles.changedAt(path.join(root, "missing-root.ts")),
        -Infinity,
      );
      assert.ok(Number.isFinite(ProjectRootFiles.changedAt(existing)));
      const ids = createFilesystemPathIdentityContext();
      const roots = {
        files: new Set([existing]),
        takenAt: Date.now(),
        complete: true,
      };
      assert.strictEqual(ProjectRootFiles.lists(roots, existing, ids), true);
      assert.strictEqual(
        ProjectRootFiles.lists(
          roots,
          path.join(root, ".", "root-entry.ts"),
          ids,
        ),
        true,
      );
      assert.strictEqual(
        ProjectRootFiles.lists(roots, path.join(root, "other.ts"), ids),
        false,
      );
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
