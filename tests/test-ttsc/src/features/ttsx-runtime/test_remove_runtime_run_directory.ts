import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { ProcessOwnedDirectory } from "../../../../../packages/ttsc/src/launcher/internal/runtime/ProcessOwnedDirectory";
import { RuntimeProjectMarker } from "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeProjectMarker";
import { removeRuntimeRunDirectory } from "../../../../../packages/ttsc/src/launcher/internal/runtime/removeRuntimeRunDirectory";

/**
 * Verify every ownership, safety-guard, retirement, direct-removal, and
 * best-effort error branch of `removeRuntimeRunDirectory`.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises `removeRuntimeRunDirectory` across pre-lock guard denial, in-lock guard denial, post-ownership guard denial, retained remote ownership, protected project-marker trees, ordinary trash retirement, emitted-marker direct removal, and best-effort lock errors.
 * @evidence contracts/testing.md#independent-expectations Verifies directory existence, `.trash` contents, and recorded observer phase sequences directly against temp directories.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts allowed vs denied `canChange` at each gate, live/remote vs unowned ownership, ordinary vs protected vs emitted-marker trees, and normal vs throwing lock acquisition.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit test operating strictly inside `os.tmpdir()` cleaned up in `finally` with zero process spawns or `process.env` mutation.
 */
export function test_remove_runtime_run_directory(): void {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-remove-run-dir-")),
  );
  try {
    // 1. Pre-lock canChange denial exits immediately without acquiring the lock or observing.
    {
      const cacheDir = path.join(root, "pre-lock-cache");
      const runDir = path.join(cacheDir, "run-1");
      fs.mkdirSync(runDir, { recursive: true });
      const phases: string[] = [];
      removeRuntimeRunDirectory(runDir, cacheDir, {
        canChange: () => false,
        observe: (phase) => phases.push(phase),
      });
      assert.equal(fs.existsSync(runDir), true);
      assert.deepEqual(phases, []);
    }

    // 2. In-lock canChange denial stops before relinquishing or removing.
    {
      const cacheDir = path.join(root, "in-lock-cache");
      const runDir = path.join(cacheDir, "run-2");
      fs.mkdirSync(runDir, { recursive: true });
      let calls = 0;
      const phases: string[] = [];
      removeRuntimeRunDirectory(runDir, cacheDir, {
        canChange: () => ++calls === 1,
        observe: (phase) => phases.push(phase),
      });
      assert.equal(fs.existsSync(runDir), true);
      assert.deepEqual(phases, ["lock-entered", "completed"]);
    }

    // 3. Post-ownership canChange denial stops before tree classification or removal.
    {
      const cacheDir = path.join(root, "post-own-cache");
      const runDir = path.join(cacheDir, "run-3");
      fs.mkdirSync(runDir, { recursive: true });
      let calls = 0;
      const phases: string[] = [];
      removeRuntimeRunDirectory(runDir, cacheDir, {
        canChange: () => ++calls <= 2,
        observe: (phase) => phases.push(phase),
      });
      assert.equal(fs.existsSync(runDir), true);
      assert.deepEqual(phases, ["lock-entered", "ownership", "completed"]);
    }

    // 4. Live remote owner retains the directory and reports owner-observation + retained.
    {
      const cacheDir = path.join(root, "retained-cache");
      const runDir = path.join(cacheDir, "run-4");
      ProcessOwnedDirectory.claim(runDir);
      fs.writeFileSync(
        path.join(runDir, "owner-999999.json"),
        JSON.stringify({ hostname: "remote-host.invalid", pid: 999999 }),
        "utf8",
      );
      const phases: string[] = [];
      removeRuntimeRunDirectory(runDir, cacheDir, {
        observe: (phase) => phases.push(phase),
      });
      assert.equal(fs.existsSync(runDir), true);
      assert.equal(phases.includes("owner-observation"), true);
      assert.equal(phases.includes("retained"), true);
      assert.equal(phases.at(-1), "completed");
    }

    // 5. Protected tree (unproved package.json under guarded canChange) is preserved.
    {
      const cacheDir = path.join(root, "protected-cache");
      const runDir = path.join(cacheDir, "run-5");
      ProcessOwnedDirectory.claim(runDir);
      fs.writeFileSync(path.join(runDir, "package.json"), "{}", "utf8");
      const phases: string[] = [];
      removeRuntimeRunDirectory(runDir, cacheDir, {
        canChange: () => true,
        observe: (phase) => phases.push(phase),
      });
      assert.equal(fs.existsSync(runDir), true);
      assert.equal(phases.includes("removed"), false);
      assert.equal(phases.at(-1), "completed");
    }

    // 6. Ordinary owned run is relinquished and retired into .trash (without observe too).
    {
      const cacheDir = path.join(root, "ordinary-cache");
      const runDir = path.join(cacheDir, "run-6");
      ProcessOwnedDirectory.claim(runDir);
      fs.writeFileSync(path.join(runDir, "a.js"), "export {};", "utf8");
      removeRuntimeRunDirectory(runDir, cacheDir);
      assert.equal(fs.existsSync(runDir), false);
      const trashEntries = fs.readdirSync(path.join(cacheDir, ".trash"));
      assert.equal(trashEntries.length, 1);
    }

    // 7. Emitted-marker tree takes the direct removal path (sustain + fs.rmSync) and reports removed.
    {
      const cacheDir = path.join(root, "emitted-marker-cache");
      const runDir = path.join(cacheDir, "run-7");
      const sourceDir = path.join(root, "source-pkg");
      fs.mkdirSync(sourceDir, { recursive: true });
      const sourcePkg = path.join(sourceDir, "package.json");
      fs.writeFileSync(sourcePkg, '{"name":"pkg"}', "utf8");
      const emitDir = path.join(runDir, "fs", "emit");
      fs.mkdirSync(emitDir, { recursive: true });
      const emittedPkg = path.join(emitDir, "package.json");
      fs.writeFileSync(emittedPkg, '{"name":"pkg"}', "utf8");
      const emittedSources = { [emittedPkg]: [sourcePkg] };
      const proofs = RuntimeProjectMarker.capture(emitDir, emittedSources);
      assert.ok(proofs !== undefined);
      fs.writeFileSync(
        path.join(runDir, "runtime-manifest.json"),
        JSON.stringify({
          depCacheDir: path.join(runDir, "deps"),
          emitDir,
          emittedSources,
          emittedProjectMarkers: proofs,
        }),
        "utf8",
      );
      const phases: string[] = [];
      removeRuntimeRunDirectory(runDir, cacheDir, {
        canChange: () => true,
        observe: (phase) => phases.push(phase),
      });
      assert.equal(fs.existsSync(runDir), false);
      assert.equal(fs.existsSync(path.join(cacheDir, ".trash")), false);
      assert.deepEqual(phases, [
        "lock-entered",
        "ownership",
        "removed",
        "completed",
      ]);
    }

    // 8. Lock acquisition error is swallowed as best-effort and reported at the "lock" stage.
    {
      const cacheDir = path.join(root, "unsafe-cache");
      const runDir = path.join(cacheDir, "run-8");
      fs.mkdirSync(runDir, { recursive: true });
      const errors: Array<{ phase: string; hasError: boolean }> = [];
      removeRuntimeRunDirectory(runDir, cacheDir, {
        systemProjectRoots: [root],
        observe: (phase, _ownership, error) => {
          if (error !== undefined) errors.push({ phase, hasError: true });
        },
      });
      assert.equal(fs.existsSync(runDir), true);
      assert.deepEqual(errors, [{ phase: "lock", hasError: true }]);
    }
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
}
