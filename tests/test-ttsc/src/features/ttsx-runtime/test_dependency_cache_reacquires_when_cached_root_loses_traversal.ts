import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { dependencyCacheRoot } from "../../../../../packages/ttsc/src/launcher/internal/runtime/dependencyCacheRoot";

/**
 * Verifies the private dependency cache root is re-acquired when the cached
 * directory loses traversal permission or disappears.
 *
 * A manifest-less process caches its private dependency directory across calls.
 * If another tool revokes traversal permission (`chmod 0o600` on POSIX,
 * producing `EACCES`) or removes that directory mid-run, reusing the stale path
 * would fail later emit writes instead of claiming a fresh traversable root.
 *
 * 1. Acquire a private dependency cache root for a temporary project and confirm a
 *    second call reuses the same directory while it remains traversable.
 * 2. Revoke traversal with `chmod 0o600`; when the OS enforces traversal refusal
 *    (POSIX non-root), assert `dependencyCacheRoot.privateRoot` allocates a
 *    distinct traversable directory.
 * 3. Remove the active cached directory and assert `privateRoot` re-acquires a
 *    fresh existing traversable directory on every platform.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls production `dependencyCacheRoot.privateRoot` against a temporary project directory, exercises reuse, POSIX `0o600` permission revocation and directory disappearance, and verifies returned paths and access permissions on disk.
 * @evidence contracts/testing.md#independent-expectations Reuse equality, distinct newly acquired directory paths, directory existence and `W_OK | X_OK` traversability come from the private-root contract independently of internal module state.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts healthy cached reuse, POSIX `EACCES` traversal revocation (guarded by actual `accessSync` enforcement so Windows/root stay honest) and cross-platform directory removal.
 * @evidence contracts/testing.md#execution-ownership Runs in-process under test-ttsc with no compiler subprocess or global replacement; restores chmod permissions and removes every allocated directory in finally.
 */
export function test_dependency_cache_reacquires_when_cached_root_loses_traversal(): void {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-dep-traversal-")),
  );
  const project = path.join(root, "project");
  fs.mkdirSync(project, { recursive: true });
  const allocated: string[] = [];
  let chmodTarget: string | undefined;
  try {
    const first = dependencyCacheRoot.privateRoot(project);
    allocated.push(first);
    assert.equal(fs.lstatSync(first).isDirectory(), true);
    fs.accessSync(first, fs.constants.W_OK | fs.constants.X_OK);

    // While traversable, the cached private root is reused.
    assert.equal(dependencyCacheRoot.privateRoot(project), first);

    let active = first;
    // POSIX non-root: revoking execute bit (0o600) causes EACCES on traversal.
    if (process.platform !== "win32") {
      fs.chmodSync(first, 0o600);
      chmodTarget = first;
      let traversalRevoked = false;
      try {
        fs.accessSync(first, fs.constants.W_OK | fs.constants.X_OK);
      } catch (error) {
        traversalRevoked =
          error instanceof Error &&
          "code" in error &&
          (error.code === "EACCES" || error.code === "EPERM");
      }
      if (traversalRevoked) {
        const second = dependencyCacheRoot.privateRoot(project);
        allocated.push(second);
        assert.notEqual(
          second,
          first,
          "cached root that lost traversal must not be reused",
        );
        assert.equal(fs.lstatSync(second).isDirectory(), true);
        fs.accessSync(second, fs.constants.W_OK | fs.constants.X_OK);
        active = second;
      }
      fs.chmodSync(first, 0o700);
      chmodTarget = undefined;
    }

    // Cross-platform check: removing the cached root forces fresh re-acquisition.
    fs.rmSync(active, { recursive: true, force: true });
    const reacquired = dependencyCacheRoot.privateRoot(project);
    allocated.push(reacquired);
    assert.notEqual(
      reacquired,
      active,
      "removed cached root must be re-acquired",
    );
    assert.equal(fs.lstatSync(reacquired).isDirectory(), true);
    fs.accessSync(reacquired, fs.constants.W_OK | fs.constants.X_OK);
  } finally {
    if (chmodTarget !== undefined) {
      try {
        fs.chmodSync(chmodTarget, 0o700);
      } catch {
        // Best-effort permission restoration before cleanup.
      }
    }
    for (const dir of allocated) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup of process-owned temp directories.
      }
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
}
