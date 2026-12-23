import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { dependencyCacheRoot } from "../../../../../packages/ttsc/src/launcher/internal/runtime/dependencyCacheRoot";
import { TestProject } from "../../../../utils/src/TestProject";
import { abandonTempDirectory } from "../../../../utils/src/abandonTempDirectory";

/**
 * Verifies which directory a process without a run manifest keeps for its
 * dependency builds, and that it is a private directory like any other.
 *
 * Reusing a directory that disappeared, or that another tool closed, would fail
 * every later write. A killed process leaves its directory behind, so the next
 * process that allocates in the same temporary directory removes it.
 *
 * 1. Acquire below the first of two temporary directories, beside the directory of
 *    an ended process: that one goes, and the new one names this process. A
 *    second acquisition keeps the first directory.
 * 2. Remove the directory: a new one is acquired.
 * 3. On POSIX, close the directory, then its parent: a new one is acquired, in the
 *    second case below the next temporary directory.
 * 4. Offer only the project's own tree: the directory lies in the project's
 *    private installation directory, and nothing appears beside `node_modules`.
 *    A project around the kept directory gets another one, and so does one
 *    whose kept directory is reached through a link since its parent moved.
 * 5. Take the process's own directory: one exit listener appears, and running it
 *    removes the directory.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production acquisition over real directories and permissions, and reads the returned path and the directory listing.
 * @evidence contracts/testing.md#independent-expectations The authored order of temporary directories and modes names every expected parent; the abandoned directory's owner is a pid no system gives out.
 * @evidence contracts/testing.md#distinguishing-cases A usable, a removed and a closed directory, a closed parent, an ended owner, and a private and an ordinary project directory take different branches. A mode that the system does not enforce, as for root, skips its step.
 * @evidence contracts/testing.md#execution-ownership The test owns one temporary tree, restores its modes, starts no process, and takes back the exit listener it caused.
 */
export function test_dependency_cache_reacquires_when_cached_root_loses_traversal(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsx-dep-acquire-"),
  );
  const directory = (...names: string[]): string => {
    const location = path.join(root, ...names);
    fs.mkdirSync(location, { recursive: true });
    return location;
  };
  const primary = directory("primary");
  const alternate = directory("alternate");
  const project = directory("project");
  const acquire = (
    current: string | undefined,
    temporaries: readonly string[] = [primary, alternate],
  ): string => dependencyCacheRoot.acquire(project, current, temporaries);

  // 1. An ended owner's directory goes, whichever caller created it.
  const ended = abandonTempDirectory("ttsx-dep-", primary);
  const first = acquire(undefined);
  assert.equal(path.dirname(first), primary);
  assert.ok(
    path.basename(first).startsWith(`ttsx-dep-p${process.pid}-`),
    first,
  );
  assert.equal(fs.existsSync(ended), false);
  assert.equal(acquire(first), first);

  // 2. A removed directory is replaced.
  fs.rmSync(first, { recursive: true });
  const second = acquire(first);
  assert.notEqual(second, first);
  assert.equal(path.dirname(second), primary);

  // 3. So is a closed one, and a closed parent passes to the next directory.
  if (process.platform !== "win32") {
    const closed = (location: string, probe: () => void): boolean => {
      fs.chmodSync(location, 0o600);
      try {
        probe();
        return false;
      } catch {
        return true;
      }
    };
    try {
      if (closed(second, () => fs.accessSync(second, fs.constants.X_OK))) {
        const third = acquire(second);
        assert.notEqual(third, second);
        assert.equal(path.dirname(third), primary);
      }
      fs.chmodSync(second, 0o700);
      if (closed(primary, () => fs.lstatSync(second)))
        assert.equal(path.dirname(acquire(second)), alternate);
    } finally {
      fs.chmodSync(primary, 0o700);
      fs.chmodSync(second, 0o700);
    }
  }

  // 4. The one place inside a project is its private installation directory.
  directory("project", "node_modules");
  const installed = acquire(undefined, [project]);
  assert.equal(
    path.dirname(installed),
    path.join(project, "node_modules", ".cache", "ttsc", "temp"),
  );
  assert.equal(acquire(installed, []), installed);
  assert.deepEqual(fs.readdirSync(project), ["node_modules"]);
  const around = dependencyCacheRoot.acquire(primary, second, [alternate]);
  assert.equal(path.dirname(around), alternate);
  const moved = path.join(root, "moved");
  fs.renameSync(primary, moved);
  fs.symlinkSync(moved, primary, "junction");
  assert.equal(path.dirname(acquire(second)), moved);

  // 5. A process removes its own directory when it ends.
  const listeners = process.listeners("exit");
  const own = dependencyCacheRoot.privateRoot(project);
  assert.equal(dependencyCacheRoot.privateRoot(project), own);
  const added = process
    .listeners("exit")
    .filter((listener) => !listeners.includes(listener));
  assert.equal(added.length, 1);
  fs.writeFileSync(path.join(own, "build.js"), "");
  process.removeListener("exit", added[0]!);
  added[0]!.call(process, 0);
  assert.equal(fs.existsSync(own), false);
}
