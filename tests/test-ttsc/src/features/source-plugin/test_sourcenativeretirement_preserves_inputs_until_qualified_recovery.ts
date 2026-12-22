import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { OwnedSynchronousProcess } from "../../../../../packages/ttsc/src/internal/OwnedSynchronousProcess";
import { SourceNativeRetirement } from "../../../../../packages/ttsc/src/internal/SourceNativeRetirement";
import { resolveSafeCacheCleanupTargets } from "../../../../../packages/ttsc/src/internal/resolveSafeCacheCleanupTargets";
import { GoBuildCacheCoordination } from "../../../../../packages/ttsc/src/plugin/internal/source/GoBuildCacheCoordination";
import { PluginBuildLockProtocol } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildLockProtocol";
import { acquirePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/acquirePluginBuildLock";
import { inspectPluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/inspectPluginBuildLock";
import { pruneGoBuildCacheRoot } from "../../../../../packages/ttsc/src/plugin/internal/source/pruneGoBuildCacheRoot";
import { prunePluginCacheRoot } from "../../../../../packages/ttsc/src/plugin/internal/source/prunePluginCacheRoot";
import { reclaimPluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/reclaimPluginBuildLock";
import { releasePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/releasePluginBuildLock";
import { waitForPluginBinary } from "../../../../../packages/ttsc/src/plugin/internal/source/waitForPluginBinary";
import { withGoBuildCacheLease } from "../../../../../packages/ttsc/src/plugin/internal/source/withGoBuildCacheLease";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the inputs of a native process whose end is unknown stay until that
 * process is confirmed joined.
 *
 * 1. Under a key lock and a Go cache lease, begin a native process and settle it
 *    as unknown.
 * 2. Try to steal, complete, age out, prune and clean each retained path.
 * 3. Recover the exact boundary as joined: the deferred cleanup runs and the key
 *    can be taken again.
 *
 * @evidence contracts/testing.md#behavioral-verification The production lock, lease, pruning, clean and retirement operations act on real files; bytes, the held generation and the lease records are read after each attempt.
 * @evidence contracts/testing.md#independent-expectations The test alone decides when the process is joined, so every earlier removal is wrong; literal bytes and the generation read before the attempts show what was kept.
 * @evidence contracts/testing.md#distinguishing-cases Independent attempts cover key completion and stealing, plugin and Go collection, an absent owner pid, an expired clock and recursive clean; the wrong boundary contrasts with the right one, and another key keeps building in the shared Go cache.
 * @evidence contracts/testing.md#execution-ownership The test owns its temporary cache, joins every heartbeat retirement and starts no process.
 */
export async function test_sourcenativeretirement_preserves_inputs_until_qualified_recovery(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-native-retention-"),
  );
  const plugins = path.join(root, "plugins");
  const cache = path.join(plugins, "entry");
  const lock = `${cache}.lock`;
  const go = path.join(root, "go-build");
  const scratch = path.join(root, "scratch");
  fs.mkdirSync(cache, { recursive: true });
  fs.mkdirSync(scratch);
  fs.mkdirSync(path.join(go, "00"), { recursive: true });
  const input = path.join(scratch, "input.txt");
  const object = path.join(go, "00", "authored-object");
  fs.writeFileSync(input, "reader input");
  fs.writeFileSync(path.join(cache, "plugin"), "plugin payload");
  fs.writeFileSync(object, "Go object payload");
  const aged = new Date(1_000);
  fs.utimesSync(object, aged, aged);
  const scope = SourceNativeRetirement.createScope("authored-original-task");
  const retirements = new Set<Promise<unknown>>();
  let generation = "";
  const failures: unknown[] = [];
  const record = (error: unknown): void => {
    if (!failures.includes(error)) failures.push(error);
  };
  const joinRetirements = async (): Promise<void> => {
    const owned = [...retirements];
    retirements.clear();
    for (const result of await Promise.allSettled(owned))
      if (result.status === "rejected") record(result.reason);
  };
  const check = (name: string, task: () => void): void => {
    try {
      task();
    } catch (error) {
      failures.push(new Error(name, { cause: error }));
    }
  };
  try {
    SourceNativeRetirement.run(scope, () =>
      OwnedSynchronousProcess.run(
        { cancel: new SharedArrayBuffer(4), retirements, failures },
        () => {
          const lease = acquirePluginBuildLock(lock);
          assert.ok(lease);
          generation = lease.generation;
          try {
            SourceNativeRetirement.register({
              fenceRoot:
                PluginBuildLockProtocol.pluginBuildLockProtocolDir(lock),
              retainedPaths: [scratch, cache, go],
            });
            SourceNativeRetirement.register({
              fenceRoot: scratch,
              retainedPaths: [scratch],
            });
            SourceNativeRetirement.register({
              fenceRoot: cache,
              retainedPaths: [cache],
            });
            try {
              withGoBuildCacheLease(go, true, () => {
                SourceNativeRetirement.begin("authored-reader");
                SourceNativeRetirement.settle(
                  "authored-reader",
                  "unknown",
                  "authored missing process-tree retirement proof",
                );
              });
            } finally {
              SourceNativeRetirement.release(() => {
                SourceNativeRetirement.forget(scratch);
                SourceNativeRetirement.forget(cache);
                fs.rmSync(scratch, { recursive: true, force: true });
              });
            }
          } finally {
            releasePluginBuildLock(lock, lease);
          }
        },
      ),
    );
    await joinRetirements();
    const protocol = PluginBuildLockProtocol.pluginBuildLockProtocolDir(lock);
    const current = path.join(protocol, "current");
    const owner = path.join(current, "owner.json");
    // Node-holder absence cannot certify an independently surviving native reader.
    const metadata = JSON.parse(fs.readFileSync(owner, "utf8"));
    fs.writeFileSync(
      owner,
      JSON.stringify({ ...metadata, pid: 2_147_483_647 }),
    );
    const now = Date.now() + 100 * 24 * 60 * 60 * 1_000;
    check("next key admission", () =>
      assert.throws(() => acquirePluginBuildLock(lock), /quarantined/),
    );
    check("owner death observation", () =>
      assert.throws(() => inspectPluginBuildLock(lock), /quarantined/),
    );
    check("unknown diagnostic left pending cannot admit or steal", () => {
      const directory = path.join(protocol, ".ttsc-native-retirements");
      const guard = path.join(directory, fs.readdirSync(directory)[0]!);
      const original = fs.readFileSync(guard);
      // Authored persisted-state input models a failed unknown update; the
      // separate protocol case owns the actual rename-refusal boundary.
      fs.writeFileSync(
        guard,
        JSON.stringify({
          ...JSON.parse(original.toString()),
          state: "pending",
          reason: undefined,
        }),
      );
      try {
        assert.equal(acquirePluginBuildLock(lock), null);
        assert.equal(inspectPluginBuildLock(lock).state, "active");
        assert.throws(
          () =>
            waitForPluginBinary({
              binaryPath: path.join(cache, "plugin"),
              lockDir: lock,
              lockInfo: {
                label: "plugin",
                pluginName: "pending-diagnostic",
                quiet: true,
              },
              timeoutMs: 0,
            }),
          /timed out.*retained paths/,
        );
        assert.throws(
          () => reclaimPluginBuildLock(lock, { protocol: "v3", generation }),
          /protected/,
        );
        assert.equal(fs.readFileSync(input, "utf8"), "reader input");
      } finally {
        fs.writeFileSync(guard, original);
      }
    });
    check("direct retirement", () =>
      assert.throws(
        () => reclaimPluginBuildLock(lock, { protocol: "v3", generation }),
        /protected/,
      ),
    );
    check("direct completion", () =>
      assert.throws(
        () =>
          releasePluginBuildLock(lock, {
            protocol: "v3",
            generation,
            completionNonce: metadata.completionNonce,
          }),
        /protected/,
      ),
    );
    check("plugin age and size", () => {
      prunePluginCacheRoot(plugins, {
        force: true,
        now,
        maxBytes: 0,
        targetBytes: 0,
        protectedAgeMs: 0,
      });
      assert.equal(
        fs.readFileSync(path.join(cache, "plugin"), "utf8"),
        "plugin payload",
      );
      assert.equal(
        fs.readFileSync(path.join(current, "generation"), "utf8").trim(),
        generation,
      );
    });
    check("Go lease age", () =>
      assert.equal(
        GoBuildCacheCoordination.collectLiveGoBuildCacheCoordinationRecords(
          go,
          GoBuildCacheCoordination.GO_BUILD_CACHE_LEASE_DIR,
          now,
        ).length,
        1,
      ),
    );
    check("expired maintenance does not serialize independent builds", () => {
      const directory = path.join(
        go,
        GoBuildCacheCoordination.GO_BUILD_CACHE_MAINTENANCE_DIR,
      );
      fs.mkdirSync(directory, { recursive: true });
      const record = path.join(directory, "authored-expired-maintenance.json");
      fs.writeFileSync(
        record,
        JSON.stringify({
          version: 1,
          pid: 2_147_483_647,
          hostname: os.hostname(),
          startedAt: 1_000,
          status: "active",
        }),
      );
      fs.utimesSync(record, aged, aged);
      try {
        assert.deepEqual(
          GoBuildCacheCoordination.collectLiveGoBuildCacheCoordinationRecords(
            go,
            GoBuildCacheCoordination.GO_BUILD_CACHE_MAINTENANCE_DIR,
            now,
          ),
          [],
        );
      } finally {
        fs.rmSync(record, { force: true });
      }
    });
    check("independent key shares protected Go cache", () => {
      const otherScope = SourceNativeRetirement.createScope(
        "independent-key-task",
      );
      const otherLock = `${path.join(plugins, "independent")}.lock`;
      SourceNativeRetirement.run(otherScope, () =>
        OwnedSynchronousProcess.run(
          { cancel: new SharedArrayBuffer(4), retirements, failures },
          () => {
            const other = acquirePluginBuildLock(otherLock);
            assert.ok(other);
            try {
              withGoBuildCacheLease(go, true, (shared) => {
                assert.equal(shared, go);
                SourceNativeRetirement.begin("independent-command");
                SourceNativeRetirement.settle("independent-command", "joined");
              });
            } finally {
              releasePluginBuildLock(otherLock, other);
            }
          },
        ),
      );
      assert.equal(SourceNativeRetirement.isProtected(go), true);
      assert.equal(
        GoBuildCacheCoordination.collectLiveGoBuildCacheCoordinationRecords(
          go,
          GoBuildCacheCoordination.GO_BUILD_CACHE_LEASE_DIR,
          now,
        ).length,
        1,
      );
    });
    check("Go object pruning", () => {
      pruneGoBuildCacheRoot(go, {
        force: true,
        now,
        maxBytes: 0,
        targetBytes: 0,
        protectedAgeMs: 0,
      });
      assert.equal(fs.readFileSync(object, "utf8"), "Go object payload");
    });
    check("explicit recursive clean", () =>
      assert.throws(
        () =>
          resolveSafeCacheCleanupTargets(path.join(root, "project"), [
            plugins,
            go,
          ]),
        /protected/,
      ),
    );
    check("direct scratch clean", () =>
      assert.throws(
        () => SourceNativeRetirement.assertCleanable(scratch),
        /protected/,
      ),
    );
    check("direct payload clean", () =>
      assert.throws(
        () => SourceNativeRetirement.assertCleanable(cache),
        /protected/,
      ),
    );
    check("wrong recovery boundary", () =>
      assert.throws(
        () =>
          SourceNativeRetirement.recover(scope, "another-boundary", "joined"),
        /unresolved/,
      ),
    );
    check("input kept", () =>
      assert.equal(fs.readFileSync(input, "utf8"), "reader input"),
    );
    SourceNativeRetirement.recover(scope, "authored-reader", "joined");
    assert.equal(fs.existsSync(scratch), false);
    assert.equal(fs.existsSync(current), false);
    assert.deepEqual(
      fs.readdirSync(
        path.join(go, GoBuildCacheCoordination.GO_BUILD_CACHE_LEASE_DIR),
      ),
      [],
    );
    const next = acquirePluginBuildLock(lock);
    assert.ok(next);
    releasePluginBuildLock(lock, next);
  } catch (error) {
    record(error);
  } finally {
    await joinRetirements();
    if (
      SourceNativeRetirement.isProtected(
        PluginBuildLockProtocol.pluginBuildLockProtocolDir(lock),
      )
    )
      TestProject.retainTemporaryDirectory(
        root,
        "Native retention regression did not confirm complete qualified recovery",
      );
  }
  if (failures.length !== 0)
    throw new AggregateError(
      failures,
      "Native retention consequence assertions failed",
    );
}
