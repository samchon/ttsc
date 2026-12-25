import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { LockHolder } from "../../../../../packages/ttsc/src/internal/LockHolder";
import { SourceNativeRetirement } from "../../../../../packages/ttsc/src/internal/SourceNativeRetirement";
import { cleanCompilerCaches } from "../../../../../packages/ttsc/src/internal/cleanCompilerCaches";
import { GoBuildCacheCoordination } from "../../../../../packages/ttsc/src/plugin/internal/source/GoBuildCacheCoordination";
import { acquirePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/acquirePluginBuildLock";
import { assertNoPluginBuildRuns } from "../../../../../packages/ttsc/src/plugin/internal/source/assertNoPluginBuildRuns";
import { buildUnderPluginLock } from "../../../../../packages/ttsc/src/plugin/internal/source/buildUnderPluginLock";
import { inspectPluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/inspectPluginBuildLock";
import { reclaimPluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/reclaimPluginBuildLock";
import { releasePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/releasePluginBuildLock";
import { withGoBuildCacheLease } from "../../../../../packages/ttsc/src/plugin/internal/source/withGoBuildCacheLease";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a build that lost a command keeps its key, its lease and its files
 * while its process lives, and blocks nobody afterwards.
 *
 * Each command left a file in the key, the scratch and the Go cache until its
 * end was confirmed. Only the process that wrote it could confirm that, so a
 * `ttsc` killed during a cold build made the key useless: every later run
 * failed or waited ten minutes, and `ttsc clean` refused the cache as well
 * (samchon/ttsc#2915).
 *
 * 1. Lose a command in a build: the key stays taken, the lease active and the
 *    scratch in place, and a clean is refused. Another key is free. A Go cache
 *    of the user's own gets no file.
 * 2. End the process, and leave the files of the earlier versions: no build
 *    refuses a clean, the key is abandoned and can be taken again, and the
 *    lease goes after its hour.
 * 3. Take a published binary beside such files without a build, and clean.
 *
 * @evidence contracts/testing.md#behavioral-verification The production lock, lease, wait and clean operations act on real files, and every answer and remaining file is read after them.
 * @evidence contracts/testing.md#independent-expectations The case decides when the command is lost and when the process ends; a pid no system gives is the ended holder.
 * @evidence contracts/testing.md#distinguishing-cases The same key is read with a living and an ended holder, the lease within its hour and after it, and the leftover files in both states an earlier version wrote.
 * @evidence contracts/testing.md#execution-ownership The case owns its folder and its locks, supplies the heartbeat and starts no process.
 */
export function test_a_lost_command_holds_its_key_only_while_its_process_lives(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-lost-command-"),
  );
  const plugins = path.join(root, "plugins");
  const cache = path.join(plugins, "entry");
  const lock = `${cache}.lock`;
  const go = path.join(root, "go-build");
  const scratch = path.join(root, "scratch");
  const project = path.join(root, "project");
  for (const directory of [cache, go, scratch, project])
    fs.mkdirSync(directory, { recursive: true });
  const leases = (now: number): string[] =>
    GoBuildCacheCoordination.collectLiveGoBuildCacheCoordinationRecords(
      go,
      GoBuildCacheCoordination.GO_BUILD_CACHE_LEASE_DIR,
      now,
    );

  // 1. The process lives.
  let beating = 0;
  const { generation, record } = SourceNativeRetirement.run(() => {
    const held = acquirePluginBuildLock(lock);
    assert.ok(held);
    const lease = GoBuildCacheCoordination.createGoBuildCacheCoordinationRecord(
      go,
      GoBuildCacheCoordination.GO_BUILD_CACHE_LEASE_DIR,
      undefined,
      () => (++beating, { stop: () => --beating }),
    );
    assert.equal(lease.startHeartbeat(), true);
    SourceNativeRetirement.begin();
    lease.finish();
    SourceNativeRetirement.release(() => fs.rmdirSync(scratch));
    assert.equal(releasePluginBuildLock(lock, held), false);
    return { generation: held.generation, record: lease.file };
  });
  assert.equal(beating, 0, "a request waits for its heartbeat to end");
  assert.equal(fs.existsSync(scratch), true);
  assert.deepEqual(leases(Date.now()), [record]);
  assert.equal(acquirePluginBuildLock(lock), null);
  assert.equal(inspectPluginBuildLock(lock).state, "active");
  const clean = (cacheDir: string | undefined): string[] =>
    cleanCompilerCaches({
      projectRoot: project,
      cacheDir,
      env: { TTSC_CACHE_DIR: root },
      userDirectory: () => path.join(root, "sessions"),
    }).removed;
  for (const cacheDir of [undefined, plugins])
    assert.throws(() => clean(cacheDir), /because pid \d+ on .* is building/);
  assert.equal(fs.existsSync(cache), true);
  const independent = path.join(plugins, "independent.lock");
  const other = acquirePluginBuildLock(independent);
  assert.ok(other);
  assert.equal(releasePluginBuildLock(independent, other), true);
  const own = path.join(root, "user-go-build");
  SourceNativeRetirement.run(() =>
    withGoBuildCacheLease(own, false, (selected) => {
      assert.equal(selected, own);
      SourceNativeRetirement.begin();
    }),
  );
  assert.equal(fs.existsSync(own), false);

  // 2. The process ended.
  const protocol = `${lock}.v3`;
  const owner = path.join(protocol, "current", "owner.json");
  const metadata = JSON.parse(fs.readFileSync(owner, "utf8")) as object;
  LockHolder.drop(protocol, generation);
  fs.writeFileSync(owner, JSON.stringify({ ...metadata, pid: 2_147_483_646 }));
  const leave = (directory: string): void =>
    TestProject.writeFiles(path.join(directory, ".ttsc-native-retirements"), {
      "lost.json": guard("unknown", directory),
      "running.json": guard("pending", directory),
    });
  for (const directory of [protocol, cache, go]) leave(directory);
  assertNoPluginBuildRuns(root);
  const seen = inspectPluginBuildLock(lock);
  assert.ok(seen.state === "abandoned");
  assert.equal(seen.fence.generation, generation);
  assert.equal(reclaimPluginBuildLock(lock, seen.fence), true);
  const next = acquirePluginBuildLock(lock);
  assert.ok(next);
  assert.equal(releasePluginBuildLock(lock, next), true);
  assert.deepEqual(leases(fs.statSync(record).mtimeMs + 3_601_000), []);

  // 3. The binary of the key, and the end of the cache.
  const binary = path.join(cache, "plugin");
  fs.writeFileSync(binary, "published");
  assert.equal(
    buildUnderPluginLock({
      cacheDir: cache,
      binaryPath: binary,
      lockInfo: { label: "plugin", pluginName: "unit", quiet: true },
      validateAdoption: () => undefined,
      touch: () => undefined,
      onReleaseFailure: () => assert.fail("the lock is released"),
      build: () => assert.fail("the binary is published"),
      wait: () => assert.fail("nobody holds the key"),
      write: (text) => assert.fail(text),
    }),
    binary,
  );
  assert.ok(clean(undefined).includes(plugins));
  assert.equal(fs.existsSync(plugins), false);
}

/** What an earlier version wrote beside the inputs of a command. */
function guard(state: "pending" | "unknown", directory: string): string {
  return JSON.stringify({
    version: 1,
    taskToken: "task",
    boundaryToken: "boundary",
    state,
    retainedPaths: [directory],
  });
}
