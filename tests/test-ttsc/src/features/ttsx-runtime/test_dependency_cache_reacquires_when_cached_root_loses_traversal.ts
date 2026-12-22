import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { dependencyCacheRoot } from "../../../../../packages/ttsc/src/launcher/internal/runtime/dependencyCacheRoot";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies which directory a process without a run manifest keeps for its
 * dependency builds, and what it removes beside it.
 *
 * Reusing a directory that disappeared, or that another tool closed, would fail
 * every later write. A killed process leaves its directory behind, so the next
 * acquisition below the same temporary directory removes it.
 *
 * 1. Acquire below the first of two temporary directories, beside directories of
 *    an ended and a running owner and an unrelated one: only the ended owner's
 *    goes. A second acquisition keeps the first directory.
 * 2. Remove the directory: a new one is acquired.
 * 3. On POSIX, close the directory, then its parent: a new one is acquired, in the
 *    second case below the next temporary directory.
 * 4. Acquire inside a project's private installation directory, refuse a
 *    project's own tree without a trace, and remove a directory whose owner record
 *    failed.
 * 5. Take the process's own directory: one exit listener appears, and running it
 *    removes the directory.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production acquisition over real directories and permissions, and reads the returned path and the directory listing.
 * @evidence contracts/testing.md#independent-expectations The authored order of temporary directories, owner records and modes names every expected parent and every directory that stays; ESRCH establishes the ended owner.
 * @evidence contracts/testing.md#distinguishing-cases A usable, a removed and a closed directory, a closed parent, an ended and a running owner in the former record format, an unrelated sibling with an ended owner, and a private and an ordinary project directory take different branches. A mode that the system does not enforce, as for root, skips its step.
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
  ): string =>
    dependencyCacheRoot.acquire(
      [project],
      current,
      temporaries.map((temporary) => ({ directory: temporary })),
    );

  // 1. An ended owner's directory goes, and nothing else.
  const absent = 2_147_483_646;
  assert.throws(() => process.kill(absent, 0), { code: "ESRCH" });
  const owned = (pid: number): string => {
    const sibling = directory(
      "primary",
      "ttsx-dep",
      `process-${pid}-0123456789abcdef`,
    );
    fs.writeFileSync(
      path.join(sibling, "owner.json"),
      JSON.stringify({ hostname: os.hostname(), pid }),
    );
    return sibling;
  };
  const ended = owned(absent);
  const running = owned(process.pid);
  // The former record names no owner outside a `process-` directory, so this one
  // has the current record, and only its own name protects it.
  const unrelated = directory("primary", "ttsx-dep", "notes");
  fs.copyFileSync(
    path.join(ended, "owner.json"),
    path.join(unrelated, `owner-${absent}.json`),
  );
  const first = acquire(undefined);
  assert.equal(path.dirname(first), path.join(primary, "ttsx-dep"));
  assert.ok(path.basename(first).startsWith(`process-${process.pid}-`), first);
  // Without its record nobody could tell later that this process ended.
  assert.deepEqual(
    fs
      .readdirSync(first)
      .map(
        (name) =>
          JSON.parse(fs.readFileSync(path.join(first, name), "utf8")).pid,
      ),
    [process.pid],
  );
  assert.deepEqual(
    [ended, running, unrelated, first].map((entry) => fs.existsSync(entry)),
    [false, true, true, true],
  );
  assert.equal(acquire(first), first);

  // 2. A removed directory is replaced.
  fs.rmSync(first, { recursive: true });
  const second = acquire(first);
  assert.notEqual(second, first);
  assert.equal(path.dirname(second), path.join(primary, "ttsx-dep"));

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
        assert.equal(path.dirname(third), path.join(primary, "ttsx-dep"));
      }
      fs.chmodSync(second, 0o700);
      const parent = path.dirname(second);
      if (closed(parent, () => fs.lstatSync(second)))
        assert.equal(
          path.dirname(acquire(second)),
          path.join(alternate, "ttsx-dep"),
        );
    } finally {
      fs.chmodSync(path.dirname(second), 0o700);
      fs.chmodSync(second, 0o700);
    }
  }

  // 4. The one place inside a project is its private installation directory.
  const installation = directory(
    "project",
    "node_modules",
    ".cache",
    "ttsc",
    "temp",
  );
  assert.equal(
    path.dirname(acquire(undefined, [project, installation])),
    path.join(installation, "ttsx-dep"),
  );
  assert.throws(
    () => acquire(undefined, [project]),
    /no private dependency cache outside/,
  );

  assert.equal(fs.existsSync(path.join(project, "ttsx-dep")), false);

  // A directory whose owner could not be recorded would stay for ever.
  const refusal = Object.assign(new Error("authored refusal"), {
    code: "EACCES",
  });
  const claimed: string[] = [];
  assert.throws(
    () =>
      dependencyCacheRoot.claimUnderTemporary(alternate, [project], (created) => {
        claimed.push(created);
        throw refusal;
      }),
    (error) => error === refusal,
  );
  assert.equal(claimed.length, 1);
  assert.equal(fs.existsSync(claimed[0]!), false);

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
