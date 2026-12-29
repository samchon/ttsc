import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { CompilationSnapshot } from "../../../../../packages/ttsc/src/compiler/internal/CompilationSnapshot";
import { RuntimeIncrementalState } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeIncrementalState";
import { WatchBuildInfo } from "../../../../../packages/ttsc/src/compiler/internal/build/WatchBuildInfo";
import { runNativeCheckWithObservations } from "../../../../../packages/ttsc/src/compiler/internal/runNativeCheckWithObservations";
import { OwnedTempDirectory } from "../../../../../packages/ttsc/src/internal/OwnedTempDirectory";
import { RenewedClaim } from "../../../../../packages/ttsc/src/internal/RenewedClaim";
import { dependencyCacheRoot } from "../../../../../packages/ttsc/src/launcher/internal/runtime/dependencyCacheRoot";
import { materializeLSPPluginManifest } from "../../../../../packages/ttsc/src/launcher/internal/ttscserver/materializeLSPPluginManifest";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies every `OwnedTempDirectory` / `createProjectTempDirectory` caller
 * releases its `RenewedClaim` registration when its lifecycle completes, and
 * `dependencyCacheRoot.privateRoot` registers at most one process `exit`
 * listener across root replacements.
 *
 * `OwnedTempDirectory.create` (also used by `createProjectTempDirectory`)
 * registers every allocated directory in the process-wide `RenewedClaim` map
 * and starts its shared renewal interval timer. Removing a directory with raw
 * `fs.rmSync` or `fs.rmdirSync` without calling `OwnedTempDirectory.release` or
 * `OwnedTempDirectory.forget` leaks every cleaned path in `RenewedClaim` for up
 * to a day.
 *
 * 1. A control directory created with `OwnedTempDirectory.create` and not yet
 *    released produces one renewal write, proving the spy detects active
 *    claims.
 * 2. `CompilationSnapshot.run` releases its claim after cleaning up its temp dir.
 * 3. `runNativeCheckWithObservations` releases its claim after cleaning up its
 *    observation directory.
 * 4. `WatchBuildInfo` releases its claim both on `release()` and when a directory
 *    loses identity and is replaced by a fresh allocation.
 * 5. `materializeLSPPluginManifest` releases its claim on `dispose()`.
 * 6. `RuntimeIncrementalState.prepareCheckSession` releases its claim on
 *    `cleanup()`.
 * 7. `dependencyCacheRoot.privateRoot` adds at most one `exit` listener even when
 *    the previous root disappears and a replacement root is allocated, and
 *    drops the vanished root's renewal claim immediately.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises production CompilationSnapshot, runNativeCheckWithObservations, WatchBuildInfo, materializeLSPPluginManifest, RuntimeIncrementalState and dependencyCacheRoot against RenewedClaim.renew.
 * @evidence contracts/testing.md#independent-expectations A control unreleased directory proves the renewal spy observes active claims; completed lifecycles must produce zero renewal writes and privateRoot at most one exit listener.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts an active unreleased claim with completed lifecycles, replaced WatchBuildInfo identity and vanished privateRoot reacquisition.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit over private temporary directories; releases every created directory and spawns no processes.
 */
export function test_ownedtempdirectory_callers_release_renewed_claims(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-caller-claims-"),
  );
  const projectRoot = path.join(root, "project");
  fs.mkdirSync(projectRoot, { recursive: true });
  const day = 24 * 60 * 60 * 1000;
  const future = Date.now() + 2 * day;
  const ledger = new TestFailureLedger();

  const renewalsOf = (targets: readonly string[]): string[] => {
    const renewed: string[] = [];
    RenewedClaim.renew(future, (file) => {
      if (targets.includes(file)) renewed.push(file);
    });
    return renewed;
  };

  ledger.row(
    "control: unreleased OwnedTempDirectory is observed by renew",
    () => {
      const control = OwnedTempDirectory.create("ttsc-ctrl-", root);
      try {
        assert.deepEqual(renewalsOf([control]), [control]);
      } finally {
        OwnedTempDirectory.release(control);
      }
      assert.deepEqual(renewalsOf([control]), []);
    },
  );

  ledger.row(
    "CompilationSnapshot.run forgets its snapshot directory claim",
    () => {
      let snapshotDir: string | undefined;
      CompilationSnapshot.run({}, projectRoot, [], (env) => {
        const file = env[CompilationSnapshot.ENV];
        assert.equal(typeof file, "string");
        snapshotDir = path.dirname(file!);
      });
      assert.ok(snapshotDir);
      assert.deepEqual(renewalsOf([snapshotDir]), []);
    },
  );

  ledger.row(
    "runNativeCheckWithObservations forgets its observation directory claim",
    () => {
      let observationDir: string | undefined;
      runNativeCheckWithObservations(
        { capabilities: { checkObservations: true } },
        (extraArgs) => {
          const arg = extraArgs.find((entry) =>
            entry.startsWith("--check-observations-json="),
          );
          assert.ok(arg);
          const file = arg.slice("--check-observations-json=".length);
          observationDir = path.dirname(file);
          fs.writeFileSync(
            file,
            JSON.stringify({
              hostInputs: [],
              hostInputHashes: {},
              hostInputRealpaths: {},
            }),
          );
          return {
            diagnostics: [],
            processCompletedNormally: true,
            status: 0,
            stderr: "",
            stdout: "",
          };
        },
        "check",
        projectRoot,
      );
      assert.ok(observationDir);
      assert.deepEqual(renewalsOf([observationDir]), []);
    },
  );

  ledger.row(
    "WatchBuildInfo forgets claims on identity loss and release",
    () => {
      const info = new WatchBuildInfo();
      const firstFile = info.file(projectRoot, [], "check.tsbuildinfo");
      assert.ok(firstFile);
      const firstDir = path.dirname(firstFile);
      fs.rmSync(firstDir, { recursive: true, force: true });
      const secondFile = info.file(projectRoot, [], "check.tsbuildinfo");
      assert.ok(secondFile);
      const secondDir = path.dirname(secondFile);
      assert.notEqual(secondDir, firstDir);
      info.release();
      assert.deepEqual(renewalsOf([firstDir, secondDir]), []);
    },
  );

  ledger.row("materializeLSPPluginManifest forgets claim on dispose", () => {
    const materialized = materializeLSPPluginManifest(
      { plugins: [] },
      projectRoot,
    );
    const dir = path.dirname(materialized.path);
    materialized.dispose();
    assert.deepEqual(renewalsOf([dir]), []);
  });

  ledger.row(
    "RuntimeIncrementalState.prepareCheckSession forgets claim on cleanup",
    () => {
      const cacheDir = path.join(root, "incremental-cache");
      fs.mkdirSync(cacheDir, { recursive: true });
      const session = RuntimeIncrementalState.prepareCheckSession({
        directory: cacheDir,
        key: "k1",
        identity: "id1",
        projectRoot,
        runDir: root,
      });
      assert.ok(session);
      const dir = session.dir;
      session.cleanup();
      assert.deepEqual(renewalsOf([dir]), []);
    },
  );

  ledger.row(
    "dependencyCacheRoot.privateRoot avoids exit listener stacking and drops vanished claims",
    () => {
      const listenersBefore = process.listeners("exit");
      const first = dependencyCacheRoot.privateRoot(projectRoot);
      const listenersAfterFirst = process.listeners("exit");
      fs.rmSync(first, { recursive: true, force: true });
      const second = dependencyCacheRoot.privateRoot(projectRoot);
      const added = process
        .listeners("exit")
        .filter((listener) => !listenersBefore.includes(listener));
      try {
        assert.notEqual(second, first);
        assert.ok(
          added.length <= 1,
          `expected at most 1 added exit listener, got ${added.length} (after first: ${listenersAfterFirst.length - listenersBefore.length})`,
        );
        assert.deepEqual(renewalsOf([first]), []);
      } finally {
        for (const listener of added) {
          process.removeListener("exit", listener);
          listener.call(process, 0);
        }
      }
    },
  );

  ledger.throwIfFailed(
    "OwnedTempDirectory callers leaked RenewedClaim entries or exit listeners",
  );
}
