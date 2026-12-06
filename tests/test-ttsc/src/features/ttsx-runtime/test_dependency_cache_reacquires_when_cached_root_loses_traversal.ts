import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Verifies the private dependency cache root is re-acquired when the cached
 * directory or its `ttsx-dep` parent loses traversal permission or disappears.
 *
 * A manifest-less process caches its private dependency directory across calls.
 * If another tool revokes traversal permission on the `ttsx-dep` parent (`chmod
 * 0o600` on POSIX, causing `lstatSync` to throw `EACCES`) or on the cached
 * directory itself (`accessSync` `EACCES`), or removes the directory mid-run,
 * reusing the stale path would fail later emit writes instead of claiming a
 * fresh traversable root under the current temp target.
 *
 * 1. Start a fresh Node process whose `TMPDIR`/`TEMP`/`TMP` points to a private
 *    link `ambient -> primary`, acquire `first = privateRoot(project)` under
 *    `primary/ttsx-dep`, and confirm a second call reuses `first`.
 * 2. On non-root POSIX, revoke traversal (`0o600`) on `path.dirname(first)`
 *    (`primary/ttsx-dep`) so `lstatSync(first)` throws `EACCES`, retarget
 *    `ambient -> alternate`, and assert `privateRoot(project)` recovers inside
 *    `alternate/ttsx-dep`; also revoke traversal (`0o600`) on the active cached
 *    root itself and assert `privateRoot(project)` allocates a fresh root.
 * 3. On every platform, retarget `ambient -> alternate` and remove the active
 *    cached root, asserting `privateRoot(project)` re-acquires a fresh
 *    traversable directory under `alternate/ttsx-dep`.
 *
 * @evidence contracts/testing.md#behavioral-verification Spawns one isolated Node process loading production `dependencyCacheRoot.privateRoot` via the unit loader with a private link-backed temp environment, exercising reuse, POSIX parent-directory `0o600` (`lstatSync` `EACCES`) recovery onto an alternate temp root, cached-directory `0o600` (`accessSync` `EACCES`) recovery, and cross-platform removal re-acquisition.
 * @evidence contracts/testing.md#independent-expectations Reuse equality, exact `primary/ttsx-dep` and `alternate/ttsx-dep` parent directories, distinct newly acquired directory paths, directory existence and `W_OK | X_OK` traversability come from the private-root contract independently of internal module state.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts healthy cached reuse, POSIX parent `EACCES` on `lstatSync` with temp retargeting to `alternate/ttsx-dep`, POSIX self `EACCES` on `accessSync` (both guarded by actual OS enforcement so Windows/root stay honest), and cross-platform removal re-acquisition onto `alternate/ttsx-dep`.
 * @evidence contracts/testing.md#execution-ownership Runs in a child Node process under test-ttsc with isolated `HOME`/`TMPDIR`/`TEMP`/`TMP` and no `process.env` mutation in the parent, no compiler subprocess or global replacement; restores `0o700` permissions and removes the private temp tree in `finally`.
 */
export function test_dependency_cache_reacquires_when_cached_root_loses_traversal(): void {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-dep-traversal-")),
  );
  const home = path.join(root, "home");
  const primary = path.join(root, "primary");
  const alternate = path.join(root, "alternate");
  const ambient = path.join(root, "ambient");
  const project = path.join(root, "project");
  const chmodTargets = [
    path.join(primary, "ttsx-dep"),
    path.join(alternate, "ttsx-dep"),
  ];
  try {
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(primary, { recursive: true });
    fs.mkdirSync(alternate, { recursive: true });
    fs.mkdirSync(project, { recursive: true });
    fs.symlinkSync(
      primary,
      ambient,
      process.platform === "win32" ? "junction" : "dir",
    );

    const modulePath = fileURLToPath(
      new URL(
        "../../../../../packages/ttsc/src/launcher/internal/runtime/dependencyCacheRoot.ts",
        import.meta.url,
      ),
    );
    const loader = new URL(
      "../../../../../config/register-unit-loader.mjs",
      import.meta.url,
    ).href;
    const script = `
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { dependencyCacheRoot } = require(${JSON.stringify(modulePath)});

const project = ${JSON.stringify(project)};
const primary = ${JSON.stringify(primary)};
const alternate = ${JSON.stringify(alternate)};
const ambient = ${JSON.stringify(ambient)};
const linkType = process.platform === "win32" ? "junction" : "dir";
const retargetAmbient = (target) => {
  fs.rmSync(ambient, { force: true });
  fs.symlinkSync(target, ambient, linkType);
};

const chmodded = [];
try {
  const first = dependencyCacheRoot.privateRoot(project);
  assert.equal(path.dirname(first), path.join(primary, "ttsx-dep"));
  assert.equal(fs.lstatSync(first).isDirectory(), true);
  fs.accessSync(first, fs.constants.W_OK | fs.constants.X_OK);

  // While traversable, the cached private root is reused.
  assert.equal(dependencyCacheRoot.privateRoot(project), first);

  let active = first;
  if (process.platform !== "win32") {
    // 1. Revoke traversal on primary/ttsx-dep (path.dirname(first)) so
    //    lstatSync(first) throws EACCES, exercising refusesDefaultPath(error),
    //    and retarget ambient -> alternate so recovery lands in alternate/ttsx-dep.
    const firstParent = path.dirname(first);
    fs.chmodSync(firstParent, 0o600);
    chmodded.push(firstParent);
    let parentTraversalRevoked = false;
    try {
      fs.lstatSync(first);
    } catch (error) {
      parentTraversalRevoked =
        error instanceof Error &&
        "code" in error &&
        (error.code === "EACCES" || error.code === "EPERM");
    }
    if (parentTraversalRevoked) {
      retargetAmbient(alternate);
      const recovered = dependencyCacheRoot.privateRoot(project);
      assert.notEqual(
        recovered,
        first,
        "cached root under non-traversable parent must not be reused",
      );
      assert.equal(
        path.dirname(recovered),
        path.join(alternate, "ttsx-dep"),
        "recovery must allocate inside alternate/ttsx-dep",
      );
      assert.equal(fs.lstatSync(recovered).isDirectory(), true);
      fs.accessSync(recovered, fs.constants.W_OK | fs.constants.X_OK);
      active = recovered;

      // 2. Also revoke traversal on the active cached directory itself so
      //    lstatSync succeeds and accessSync(W_OK | X_OK) throws EACCES.
      fs.chmodSync(active, 0o600);
      chmodded.push(active);
      let selfTraversalRevoked = false;
      try {
        fs.accessSync(active, fs.constants.W_OK | fs.constants.X_OK);
      } catch (error) {
        selfTraversalRevoked =
          error instanceof Error &&
          "code" in error &&
          (error.code === "EACCES" || error.code === "EPERM");
      }
      if (selfTraversalRevoked) {
        const third = dependencyCacheRoot.privateRoot(project);
        assert.notEqual(
          third,
          active,
          "cached root that lost self traversal must not be reused",
        );
        assert.equal(path.dirname(third), path.join(alternate, "ttsx-dep"));
        assert.equal(fs.lstatSync(third).isDirectory(), true);
        fs.accessSync(third, fs.constants.W_OK | fs.constants.X_OK);
        active = third;
      }
    }
  }

  // 3. Cross-platform check: retarget ambient -> alternate and remove active root.
  retargetAmbient(alternate);
  fs.rmSync(active, { recursive: true, force: true });
  const reacquired = dependencyCacheRoot.privateRoot(project);
  assert.notEqual(
    reacquired,
    active,
    "removed cached root must be re-acquired",
  );
  assert.equal(
    path.dirname(reacquired),
    path.join(alternate, "ttsx-dep"),
    "re-acquired root must land under alternate/ttsx-dep",
  );
  assert.equal(fs.lstatSync(reacquired).isDirectory(), true);
  fs.accessSync(reacquired, fs.constants.W_OK | fs.constants.X_OK);
} finally {
  for (const target of chmodded.reverse()) {
    try {
      fs.chmodSync(target, 0o700);
    } catch {}
  }
}
`;
    const run = childProcess.spawnSync(
      process.execPath,
      ["--import", loader, "-e", script],
      {
        cwd: project,
        env: {
          ...process.env,
          HOME: home,
          USERPROFILE: home,
          LOCALAPPDATA: path.join(home, "AppData", "Local"),
          XDG_CACHE_HOME: path.join(home, "xdg"),
          TMPDIR: ambient,
          TEMP: ambient,
          TMP: ambient,
          TTSX_RUNTIME_MANIFEST: undefined,
        },
        encoding: "utf8",
        timeout: 60_000,
        windowsHide: true,
      },
    );
    assert.equal(run.error, undefined, run.error?.message);
    assert.equal(run.signal, null, run.stderr);
    assert.equal(run.status, 0, run.stderr || run.stdout);
  } finally {
    if (process.platform !== "win32") {
      for (const target of chmodTargets) {
        try {
          fs.chmodSync(target, 0o700);
        } catch {
          // Best-effort permission restoration before cleanup.
        }
      }
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
}
