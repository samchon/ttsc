import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { LockRecord } from "../../../../../packages/ttsc/src/internal/LockRecord";
import type { PluginBuildLockLease } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildLockLease";
import { acquirePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/acquirePluginBuildLock";
import { inspectPluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/inspectPluginBuildLock";
import { prunePluginCacheRoot } from "../../../../../packages/ttsc/src/plugin/internal/source/prunePluginCacheRoot";
import { reclaimPluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/reclaimPluginBuildLock";
import { releasePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/releasePluginBuildLock";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a build that asks for a key while its unused lock root is removed
 * keeps the lock it gets.
 *
 * The collector closed the file of its own lock before it moved the root aside.
 * A closed file tells of an ended holder, so on macOS a build took the key over
 * and the rename then moved its lock away (samchon/ttsc#2909).
 *
 * 1. Leave a coordination root without a binary, whose last holder ended.
 * 2. Remove it, and ask for its key as a build does right before the first rename
 *    or removal of the collector: the build waits, or gets a lock that stands
 *    after the removal.
 * 3. Repeat with a new root for every later step, until the removal shows none.
 *
 * @evidence contracts/testing.md#behavioral-verification The production collector and lock protocol act on real directories; the build asks from the filesystem call the collector makes next.
 * @evidence contracts/testing.md#independent-expectations A lock a build was given must name that build's generation until it releases it, whatever the collector does.
 * @evidence contracts/testing.md#distinguishing-cases Every step of the removal, before and after the root is aside, with a build that gets the key and one that waits. On the former order the first step fails on macOS.
 * @evidence contracts/testing.md#execution-ownership One test-owned cache root; the replaced filesystem functions return after each removal, and no process starts.
 */
export function test_pruneplugincacheroot_leaves_a_build_the_lock_it_got(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-prune-asked-"),
  );
  const wrong: string[] = [];
  let step = 0;
  for (; ; ++step) {
    // 1.
    const lock = path.join(root, `key-${step}.lock`);
    leaveUnused(lock);

    // 2.
    const asked = pruneAsked(root, lock, step);
    if (asked === null) break;
    const standing = LockRecord.generation(path.join(`${lock}.v3`, "current"));
    // A build that got nothing finds the key free after the removal.
    const later = asked.lease === null ? acquirePluginBuildLock(lock) : null;
    const kept =
      asked.lease === null
        ? later !== null
        : standing === asked.lease.generation;
    if (!kept)
      wrong.push(
        `step ${step}, before ${asked.operation}: the lock was ${asked.state}, and the build ${asked.lease === null ? "never gets it" : "lost it"}`,
      );
    const lease = asked.lease ?? later;
    if (lease !== null) releasePluginBuildLock(lock, lease);
  }

  // 3.
  assert.ok(step >= 2, `the removal showed ${step} steps`);
  assert.deepEqual(wrong, []);
}

/** What a build that asked during the removal found, and before which call. */
interface IAsked {
  operation: string;
  state: string;
  lease: PluginBuildLockLease | null;
}

/** Leave a coordination root without a binary, whose last holder ended. */
function leaveUnused(lock: string): void {
  const lease = acquirePluginBuildLock(lock);
  assert.ok(lease);
  assert.equal(releasePluginBuildLock(lock, lease), true);
  const record = path.join(
    `${lock}.v3`,
    "retired",
    lease.generation,
    "owner.json",
  );
  const owner = JSON.parse(fs.readFileSync(record, "utf8")) as object;
  fs.writeFileSync(record, JSON.stringify({ ...owner, pid: 2_147_483_646 }));
}

/** Prune, and ask for the key right before the given step of its removal. */
function pruneAsked(root: string, lock: string, step: number): IAsked | null {
  const { renameSync, rmSync } = fs;
  const answers: IAsked[] = [];
  const failures: unknown[] = [];
  let removing = false;
  let left = step;
  const before = (name: string, location: fs.PathLike): void => {
    if (!removing || !String(location).startsWith(`${lock}.v3`)) return;
    if (left-- !== 0) return;
    removing = false;
    try {
      answers.push({
        operation: `${name} ${path.basename(String(location))}`,
        ...ask(lock),
      });
    } catch (error) {
      // The collector would swallow it.
      failures.push(error);
    }
  };
  Object.assign(fs, {
    renameSync: (from: fs.PathLike, to: fs.PathLike): void => {
      before("renameSync", from);
      renameSync(from, to);
    },
    rmSync: (location: fs.PathLike, options?: fs.RmOptions): void => {
      before("rmSync", location);
      rmSync(location, options);
    },
  });
  try {
    prunePluginCacheRoot(root, {
      acquireRoot: (lockDir, acquire) => {
        const lease = acquire(lockDir);
        if (lockDir === lock) removing = lease !== null;
        return lease;
      },
      force: true,
    });
  } finally {
    Object.assign(fs, { renameSync, rmSync });
  }
  if (failures.length !== 0) throw failures[0];
  return answers[0] ?? null;
}

/** Ask as a build does, which takes over what an ended holder left. */
function ask(lock: string): Omit<IAsked, "operation"> {
  const free = acquirePluginBuildLock(lock);
  if (free !== null) return { state: "free", lease: free };
  const seen = inspectPluginBuildLock(lock);
  return {
    state: seen.state,
    lease:
      seen.state === "abandoned" && reclaimPluginBuildLock(lock, seen.fence)
        ? acquirePluginBuildLock(lock)
        : null,
  };
}
