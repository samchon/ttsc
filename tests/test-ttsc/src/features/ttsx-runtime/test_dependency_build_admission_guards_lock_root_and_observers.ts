import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { DependencyBuildAdmission } from "../../../../../packages/ttsc/src/launcher/internal/runtime/DependencyBuildAdmission";
import { ttsxLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/ttsxLock";
import { DirectoryLock } from "../../../../../packages/ttsc/src/system/lock/DirectoryLock";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies `DependencyBuildAdmission` checks the lock root directory itself and
 * `current/observers` before mutating or reclaiming a managed lock.
 *
 * 1. Deny `canChange` on `lockDir` itself: `DependencyBuildAdmission.run` must
 *    bypass lock acquisition and run `build()` directly without creating
 *    `lockDir`.
 * 2. Place an abandoned generation in `lockDir`, allow `lockDir`/`current`/
 *    `retired` but deny `canChange` on `current/observers`: `run` must refuse
 *    to reclaim the abandoned generation and fall back to running `build()`.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises `DependencyBuildAdmission.run` over real temporary directories with explicit `canChange` boundary predicates.
 * @evidence contracts/testing.md#independent-expectations Lock directory absence, untouched abandoned generation, and build invocation counts are independently asserted.
 * @evidence contracts/testing.md#distinguishing-cases Refusing `lockDir` contrasts with refusing `current/observers` while allowing `current` and `retired`.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit over private temporary directories; starts no child process.
 */
export function test_dependency_build_admission_guards_lock_root_and_observers(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-dep-admission-guard-"),
  );
  const ledger = new TestFailureLedger();

  ledger.row(
    "refuses lockDir mutation when canChange(lockDir) is false",
    () => {
      const cacheDir = path.join(root, "root-denied-cache");
      const metaPath = path.join(cacheDir, "meta.json");
      const lockDir = path.join(root, "root-denied.lock");
      let builds = 0;
      const result = DependencyBuildAdmission.run(
        cacheDir,
        metaPath,
        lockDir,
        () => {
          builds += 1;
          return {
            emitDir: path.join(cacheDir, "gen-1"),
            rootDir: root,
            outputs: [],
            emittedSources: {},
            moduleOptions: {},
          };
        },
        1_000,
        (directory) => directory !== lockDir,
      );
      assert.equal(builds, 1);
      assert.equal(result.emitDir, path.join(cacheDir, "gen-1"));
      assert.equal(
        fs.existsSync(lockDir),
        false,
        "lockDir must not be created when canChange(lockDir) is false",
      );
    },
  );

  ledger.row(
    "refuses reclaim when canChange(current/observers) is false",
    () => {
      const cacheDir = path.join(root, "obs-denied-cache");
      const metaPath = path.join(cacheDir, "meta.json");
      const lockDir = path.join(root, "obs-denied.lock");
      const currentDir = path.join(lockDir, DirectoryLock.CURRENT);
      const observersDir = path.join(currentDir, DirectoryLock.OBSERVERS);
      fs.mkdirSync(currentDir, { recursive: true });
      // Empty generation/owner records produce an abandoned lock without a live holder.
      fs.writeFileSync(path.join(currentDir, "generation"), "");
      fs.writeFileSync(path.join(currentDir, "owner.json"), "");
      assert.equal(ttsxLock(lockDir).inspect().state, "abandoned");

      let builds = 0;
      const result = DependencyBuildAdmission.run(
        cacheDir,
        metaPath,
        lockDir,
        () => {
          builds += 1;
          return {
            emitDir: path.join(cacheDir, "gen-2"),
            rootDir: root,
            outputs: [],
            emittedSources: {},
            moduleOptions: {},
          };
        },
        1_000,
        (directory) => directory !== observersDir,
      );
      assert.equal(builds, 1);
      assert.equal(result.emitDir, path.join(cacheDir, "gen-2"));
      assert.equal(
        fs.existsSync(observersDir),
        false,
        "observers directory must not be written when canChange(current/observers) is false",
      );
      assert.equal(
        fs.existsSync(currentDir),
        true,
        "abandoned generation must not be reclaimed when observers boundary is denied",
      );
    },
  );

  ledger.throwIfFailed("DependencyBuildAdmission boundary guard failures");
}
