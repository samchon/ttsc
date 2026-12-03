import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { pruneGoBuildCacheRoot } from "../../../../../packages/ttsc/src/plugin/internal/source/pruneGoBuildCacheRoot";
import { prunePackageArtifactRoot } from "../../../../../packages/ttsc/src/plugin/internal/source/prunePackageArtifactRoot";
import { resolvePluginCacheRoot } from "../../../../../packages/ttsc/src/plugin/internal/source/resolvePluginCacheRoot";
import { resolveSourceBuildCachePaths } from "../../../../../packages/ttsc/src/plugin/internal/source/resolveSourceBuildCachePaths";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies Go cache maintenance respects budgets, leases and path ownership.
 *
 * 1. Seed ordered object populations and prune to literal byte budgets.
 * 2. Move a prepared lease past its grace period with the objects held fixed.
 * 3. Prune after a future marker and verify the external hard-link target.
 * 4. Resolve caller-owned caches and verify the entries remain untouched.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the actual cache collectors and the public root resolution used by preparation. It checks precise retained populations, external marker bytes, object content and maintenance-file absence.
 * @evidence contracts/testing.md#independent-expectations Authored byte counts and timestamps prescribe the budget and recency order. A 31-day-old artifact generation and a two-hour-old build lease exhaust their published lifetimes without using any output of the collectors as an oracle.
 * @evidence contracts/testing.md#distinguishing-cases A protected record, expired record, bounded recent cohort, oversized recent neighbor, future maintenance marker and user or explicitly selected roots remain distinct. The separate E2E owner observes actual heartbeat permissions and cross-process release.
 * @evidence contracts/testing.md#execution-ownership TestExecutor runs this named source unit. It supplies file timestamps and a prepared lease to the shipped operations on real temporary files. No compiler, toolchain or independent product process is launched. The collectors own their maintenance heartbeat.
 */
export function test_go_cache_pruning_respects_object_budgets_and_ownership(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-cache-budget-"),
  );
  const now = Math.floor(Date.now() / 1_000) * 1_000;
  const goCache = path.join(root, "go-build");
  const leaseDirectory = path.join(goCache, ".ttsc-build-leases");
  const lease = path.join(leaseDirectory, "prepared-owner.json");
  const artifactRoot = path.join(root, "package-artifacts");
  const body = path.join(artifactRoot, "base", "packs", "old-body");

  const oldObjects = [
    writeObject(goCache, "00", now - 30_000),
    writeObject(goCache, "01", now - 20_000),
    writeObject(goCache, "02", now - 10_000),
  ];
  fs.mkdirSync(leaseDirectory);
  fs.writeFileSync(
    lease,
    JSON.stringify({
      directoryName: ".ttsc-build-leases",
      hostname: "localhost",
      pid: 2_147_483_647,
      startedAt: now,
      status: "active",
      version: 1,
    }),
  );
  setTimes(lease, now);
  fs.mkdirSync(path.dirname(body), { recursive: true });
  fs.writeFileSync(body, "retained body");
  fs.writeFileSync(
    path.join(artifactRoot, ".last-used"),
    `${now - 31 * 24 * 60 * 60 * 1_000}\n`,
  );
  const maintain = () => {
    pruneGoBuildCacheRoot(goCache, {
      force: true,
      maxBytes: 8,
      now,
      protectedAgeMs: 0,
      targetBytes: 4,
    });
    prunePackageArtifactRoot(goCache, artifactRoot, now);
  };
  maintain();
  assert.deepEqual(oldObjects.map(fs.existsSync), [true, true, true]);
  assert.equal(fs.readFileSync(body, "utf8"), "retained body");

  setTimes(lease, now - 2 * 60 * 60 * 1_000);
  maintain();
  assert.deepEqual(oldObjects.map(fs.existsSync), [false, false, true]);
  assert.equal(fs.existsSync(lease), false);
  assert.equal(fs.existsSync(artifactRoot), false);

  const equalCache = path.join(root, "equal-objects");
  const equal = [
    writeObject(equalCache, "10", now - 4_000),
    writeObject(equalCache, "11", now - 3_000),
    writeObject(equalCache, "12", now - 2_000),
    writeObject(equalCache, "13", now - 1_000),
  ];
  pruneGoBuildCacheRoot(equalCache, {
    force: true,
    maxBytes: 12,
    now,
    protectedAgeMs: 60_000,
    targetBytes: 8,
  });
  assert.deepEqual(equal.map(fs.existsSync), [false, false, true, true]);

  const unevenCache = path.join(root, "uneven-objects");
  const uneven = [
    writeObject(unevenCache, "14", now - 30_000),
    writeObject(unevenCache, "15", now - 2_000, "123456"),
    writeObject(unevenCache, "16", now - 1_000, "123456"),
  ];
  pruneGoBuildCacheRoot(unevenCache, {
    force: true,
    maxBytes: 8,
    now,
    protectedAgeMs: 60_000,
    targetBytes: 8,
  });
  assert.deepEqual(uneven.map(fs.existsSync), [false, false, true]);

  const rollback = path.join(root, "rollback");
  const old = writeObject(rollback, "20", now - 30_000);
  const marker = path.join(rollback, ".ttsc-gc");
  const external = path.join(root, "external-marker");
  const future = `${now + 24 * 60 * 60 * 1_000}\n`;
  fs.writeFileSync(external, future);
  fs.linkSync(external, marker);
  const externalTimestamp = fs.statSync(external, { bigint: true }).mtimeNs;
  pruneGoBuildCacheRoot(rollback, {
    maxBytes: 0,
    now,
    protectedAgeMs: 0,
    targetBytes: 0,
  });
  assert.equal(fs.existsSync(old), false);
  assert.equal(fs.readFileSync(marker, "utf8"), `${now}\n`);
  assert.equal(fs.readFileSync(external, "utf8"), future);
  assert.equal(
    fs.statSync(external, { bigint: true }).mtimeNs,
    externalTimestamp,
  );

  const project = path.join(root, "project");
  const explicit = path.join(root, "cache-option");
  const environment = path.join(root, "cache-environment");
  const explicitGo = path.join(root, "go-cache-environment");
  const user = path.join(root, "user-gocache");
  fs.mkdirSync(path.join(project, "node_modules"), { recursive: true });
  for (const [cacheDir, env, goRoot] of [
    [explicit, {}, path.join(explicit, "go-build")],
    [
      undefined,
      { TTSC_CACHE_DIR: environment },
      path.join(environment, "go-build"),
    ],
    [undefined, { TTSC_GO_CACHE_DIR: explicitGo }, explicitGo],
    [undefined, { GOCACHE: user }, user],
  ] as const) {
    const object = writeObject(goRoot, "22", now - 30_000);
    assert.equal(
      resolveSourceBuildCachePaths(project, cacheDir, env).goBuildRoot,
      goRoot,
    );
    resolvePluginCacheRoot(project, cacheDir, env);
    assert.equal(fs.readFileSync(object, "utf8"), "data");
    assert.equal(fs.existsSync(path.join(goRoot, ".ttsc-gc")), false);
    assert.equal(fs.existsSync(path.join(goRoot, ".ttsc-maintenance")), false);
  }
}

function writeObject(
  root: string,
  bucket: string,
  mtime: number,
  contents: string = "data",
): string {
  const directory = path.join(root, bucket);
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, "object");
  fs.writeFileSync(file, contents);
  setTimes(file, mtime);
  return file;
}

function setTimes(file: string, time: number): void {
  const timestamp = new Date(time);
  fs.utimesSync(file, timestamp, timestamp);
}
