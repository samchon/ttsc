import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { OwnedSynchronousProcess } from "../../../../../packages/ttsc/src/internal/OwnedSynchronousProcess";
import { pruneGoBuildCacheRoot } from "../../../../../packages/ttsc/src/plugin/internal/source/pruneGoBuildCacheRoot";
import { prunePackageArtifactRoot } from "../../../../../packages/ttsc/src/plugin/internal/source/prunePackageArtifactRoot";
import { resolvePluginCacheRoot } from "../../../../../packages/ttsc/src/plugin/internal/source/resolvePluginCacheRoot";
import { resolveSourceBuildCachePaths } from "../../../../../packages/ttsc/src/plugin/internal/source/resolveSourceBuildCachePaths";
import { withGoBuildCacheLease } from "../../../../../packages/ttsc/src/plugin/internal/source/withGoBuildCacheLease";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies Go cache maintenance respects budgets, leases and path ownership.
 *
 * 1. Seed ordered object populations and prune to literal byte budgets. Contrast
 *    an expired prepared lease with a real admitted and closed lease.
 * 2. Refuse one removal, and require the recent cohort kept and an earlier next
 *    pass; stay between target and limit, and require nothing removed. Prune
 *    without a heartbeat and beside a build that began meanwhile, and require
 *    nothing removed; then require the oldest object alone removed.
 * 3. Add objects within a day of a pass: only the changed buckets are read, again
 *    while another build may write there, in the seconds after a change, and
 *    when the record is damaged or older than the last pass. A pass starts once
 *    the sum passes the limit (samchon/ttsc#2794). Buckets that leave meanwhile
 *    count nothing.
 * 4. Prune a cache that links to objects outside it, and require those kept. Prune
 *    after a future marker and verify the external hard-link target. Resolve
 *    caller-owned caches and verify the entries remain untouched.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the actual cache collectors and the public root resolution used by preparation. It checks precise retained populations, external marker bytes, object content and maintenance-file absence.
 * @evidence contracts/testing.md#independent-expectations Authored byte counts and timestamps prescribe the budget and recency order. A 31-day-old artifact generation and a two-hour-old build lease exhaust their published lifetimes without using any output of the collectors as an oracle.
 * @evidence contracts/testing.md#distinguishing-cases A protected record, expired record, live lease and its release, bounded recent cohort, oversized recent neighbor, future maintenance marker and user or explicitly selected roots remain distinct. The cancellation unit owns the permission-selected child fallback.
 * @evidence contracts/testing.md#execution-ownership TestExecutor runs this named source unit. It supplies authored timestamps to the shipped operations and joins the actual lease and maintenance heartbeat retirements. It invokes no compiler, installation or Go tool.
 */
export async function test_go_cache_pruning_respects_object_budgets_and_ownership(): Promise<void> {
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
  const seedArtifacts = () => {
    fs.mkdirSync(path.dirname(body), { recursive: true });
    fs.writeFileSync(body, "retained body");
    fs.writeFileSync(
      path.join(artifactRoot, ".last-used"),
      `${now - 31 * 24 * 60 * 60 * 1_000}\n`,
    );
  };
  seedArtifacts();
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

  seedArtifacts();
  const retirements = new Set<Promise<unknown>>();
  const scope = { cancel: new SharedArrayBuffer(4), retirements };
  try {
    OwnedSynchronousProcess.run(scope, () => {
      withGoBuildCacheLease(goCache, true, () => {
        prunePackageArtifactRoot(goCache, artifactRoot, now);
        assert.equal(fs.readFileSync(body, "utf8"), "retained body");
      });
    });
    assert.ok(retirements.size > 0, "The live heartbeat must be joined");
    await Promise.all(retirements);
    OwnedSynchronousProcess.run(scope, () => {
      prunePackageArtifactRoot(goCache, artifactRoot, now);
    });
    assert.equal(fs.existsSync(artifactRoot), false);
  } finally {
    const settled = await Promise.allSettled(retirements);
    assert.deepEqual(
      settled.filter((result) => result.status === "rejected"),
      [],
    );
  }

  // The passes above started the shipped heartbeat, a thread that costs more
  // than everything else a pass does. The ones below answer for it here.
  type Options = NonNullable<Parameters<typeof pruneGoBuildCacheRoot>[1]>;
  const prune = (cache: string, options: Options): void => {
    let running = 0;
    pruneGoBuildCacheRoot(cache, {
      startHeartbeat: () => (++running, { stop: () => --running }),
      ...options,
    });
    assert.equal(running, 0, "the pass left its heartbeat running");
  };

  const equalCache = path.join(root, "equal-objects");
  const equal = [
    writeObject(equalCache, "10", now - 4_000),
    writeObject(equalCache, "11", now - 3_000),
    writeObject(equalCache, "12", now - 2_000),
    writeObject(equalCache, "13", now - 1_000),
  ];
  prune(equalCache, {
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
  prune(unevenCache, {
    force: true,
    maxBytes: 8,
    now,
    protectedAgeMs: 60_000,
    targetBytes: 8,
  });
  assert.deepEqual(uneven.map(fs.existsSync), [false, false, true]);

  // The oldest object cannot be removed. The recent cohort then keeps the pass
  // from taking its place: Go dates a hit up to an hour late, so an object an
  // hour and a half old counts as recent and one of three hours does not.
  const heldCache = path.join(root, "held-objects");
  const minute = 60 * 1_000;
  const refused = writeObject(heldCache, "30", now - 240 * minute, "12345678");
  const stale = writeObject(heldCache, "31", now - 180 * minute);
  const late = writeObject(heldCache, "32", now - 90 * minute);
  const recent = writeObject(heldCache, "33", now - minute);
  const day = 24 * 60 * minute;
  prune(heldCache, {
    force: true,
    maxBytes: 14,
    now,
    protectedAgeMs: 60 * minute,
    remove: (file) => {
      if (file === refused) throw new Error("held by another process");
      fs.rmSync(file);
    },
    targetBytes: 12,
  });
  assert.deepEqual([refused, stale, late, recent].map(fs.existsSync), [
    true,
    false,
    true,
    true,
  ]);
  assert.equal(
    fs.readFileSync(path.join(heldCache, ".ttsc-gc"), "utf8"),
    `${now - day + 60 * minute}\n`,
    "a cache still over its limit is due again after the recent hour",
  );

  // Between the target and the limit nothing goes, and the next pass is a day
  // away. Only Go's own two-digit directories hold objects.
  const calmCache = path.join(root, "calm-objects");
  const calm = [
    writeObject(calmCache, "41", now - 240 * minute),
    writeObject(calmCache, "40", now - 180 * minute, "123456"),
  ];
  const others = ["4", "420", "zz", "trim"].map((name) =>
    writeObject(calmCache, name, now - 240 * minute, "123456789012"),
  );
  const pruneCalm = (
    maxBytes: number,
    targetBytes: number,
    options?: Options,
  ): void =>
    prune(calmCache, {
      force: true,
      maxBytes,
      now,
      protectedAgeMs: 0,
      targetBytes,
      ...options,
    });
  pruneCalm(12, 8);
  assert.deepEqual(calm.map(fs.existsSync), [true, true]);
  assert.equal(
    fs.readFileSync(path.join(calmCache, ".ttsc-gc"), "utf8"),
    `${now}\n`,
  );

  // A pass without a heartbeat, or beside a build, removes nothing. The build
  // may come once the pass began.
  const claim = (cache: string): string => {
    const lease = path.join(cache, ".ttsc-build-leases", "writer.json");
    fs.mkdirSync(path.dirname(lease), { recursive: true });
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
    return lease;
  };
  pruneCalm(0, 0, { startHeartbeat: () => undefined });
  assert.deepEqual(calm.map(fs.existsSync), [true, true]);
  pruneCalm(0, 0, {
    startHeartbeat: () => {
      claim(calmCache);
      return { stop: () => undefined };
    },
  });
  assert.deepEqual(calm.map(fs.existsSync), [true, true]);
  assert.deepEqual(
    fs.readdirSync(path.join(calmCache, ".ttsc-maintenance")),
    [],
    "a record would block Go",
  );
  fs.rmSync(path.join(calmCache, ".ttsc-build-leases"), { recursive: true });

  // The oldest object goes first, and nothing more once the target is reached.
  pruneCalm(9, 6);
  assert.deepEqual(calm.map(fs.existsSync), [false, true]);
  pruneCalm(0, 0);
  assert.deepEqual(calm.map(fs.existsSync), [false, false]);
  assert.deepEqual(others.map(fs.existsSync), [true, true, true, true]);

  // Within a day of a pass a build measures only the buckets it changed.
  const grownCache = path.join(root, "grown-objects");
  const oldest = writeObject(grownCache, "50", now - 240 * minute, "123456");
  writeObject(grownCache, "51", now - 180 * minute);
  const add = (bucket: string, name: string, contents: string): void =>
    fs.writeFileSync(path.join(grownCache, bucket, name), contents);
  const redate = (bucket: string, age: number): void =>
    setTimes(path.join(grownCache, bucket), now - age);
  redate("50", 240 * minute);
  redate("51", 180 * minute);
  const collectedAt = path.join(grownCache, ".ttsc-gc");
  fs.writeFileSync(collectedAt, `${now}\n`);
  const grow = (at: number = now, meanwhile?: () => void): string[] => {
    const work: string[] = [];
    prune(grownCache, {
      grown: true,
      maxBytes: 12,
      now: at,
      onWork: (kind) => {
        work.push(kind);
        if (kind === "measure") meanwhile?.();
      },
      protectedAgeMs: 0,
      targetBytes: 8,
    });
    return work;
  };
  const [none, one, both] = [0, 1, 2].map((buckets) => [
    "resolve",
    ...Array<string>(buckets).fill("measure"),
  ]);
  assert.deepEqual(grow(), both);
  assert.deepEqual(grow(), none);
  // The next object may get the date of a bucket that has just changed.
  add("50", "second", "1");
  assert.deepEqual([grow(), grow()], [one, one]);
  redate("50", 2_000);
  assert.deepEqual([grow(), grow()], [one, one]);
  redate("50", 3_000);
  assert.deepEqual([grow(), grow()], [one, none]);

  // What another build may still be writing is measured again.
  const writer = claim(grownCache);
  redate("50", 200 * minute);
  assert.deepEqual([grow(), grow()], [one, one]);
  fs.rmSync(writer);
  assert.deepEqual([grow(), grow()], [one, none]);
  // It may end or begin while the buckets are read.
  claim(grownCache);
  redate("50", 210 * minute);
  assert.deepEqual(
    grow(now, () => fs.rmSync(writer)),
    one,
  );
  assert.deepEqual([grow(), grow()], [one, none]);
  redate("50", 220 * minute);
  assert.deepEqual(
    grow(now, () => void claim(grownCache)),
    one,
  );
  fs.rmSync(writer);
  assert.deepEqual([grow(), grow()], [one, none]);

  // Buckets that leave while the first one is read count nothing.
  const leaving = path.join(root, "leaving-objects");
  writeObject(leaving, "60", now - minute, "123456");
  writeObject(leaving, "61", now - minute, "123456");
  fs.writeFileSync(path.join(leaving, ".ttsc-gc"), `${now}\n`);
  const left: string[] = [];
  prune(leaving, {
    grown: true,
    maxBytes: 10,
    now,
    onWork: (kind) => {
      left.push(kind);
      if (kind === "measure")
        for (const bucket of ["60", "61"])
          fs.rmSync(path.join(leaving, bucket), { recursive: true });
    },
    targetBytes: 0,
  });
  assert.deepEqual(left, one);

  // A record that cannot be true is not used, nor one from before another pass.
  const measured = path.join(grownCache, ".ttsc-gc-size");
  const dated = fs.statSync(path.join(grownCache, "50")).mtimeMs;
  const under = `{"marker":"${now}\\n","buckets":`;
  for (const record of [
    "{",
    "{}",
    `${under}{}}`,
    `${under}[["50"]]}`,
    `${under}[["50",[${dated},-9]]]}`,
  ]) {
    fs.writeFileSync(measured, record);
    assert.deepEqual(grow(), both, record);
  }
  assert.deepEqual(grow(), none);
  fs.writeFileSync(collectedAt, `${now - 1_000}\n`);
  assert.deepEqual([grow(), grow()], [both, none]);

  // Over the limit the oldest object goes, and everything is measured anew.
  add("51", "second", "123");
  assert.deepEqual(grow(), [...one!, "snapshot"]);
  assert.equal(fs.existsSync(oldest), false);
  assert.deepEqual(grow(), both);
  assert.deepEqual(grow(now + day), [...none!, "snapshot"], "a day later");
  assert.deepEqual(grow(), [...none!, "snapshot"], "a pass in the future");

  // A link in the cache leads to objects that are not the cache's to delete.
  const linkedCache = path.join(root, "linked-objects");
  const outside = path.join(root, "outside");
  const foreign = [
    writeObject(outside, "18", now - 30_000),
    writeObject(outside, "19", now - 30_000),
  ];
  const own = writeObject(linkedCache, "17", now - 30_000);
  fs.symlinkSync(
    path.join(outside, "18"),
    path.join(linkedCache, "18"),
    process.platform === "win32" ? "junction" : "dir",
  );
  // Windows lets only a privileged account link a file.
  const link = path.join(linkedCache, "17", "linked");
  if (process.platform !== "win32") fs.symlinkSync(foreign[1]!, link);
  prune(linkedCache, {
    force: true,
    maxBytes: 0,
    now,
    protectedAgeMs: 0,
    targetBytes: 0,
  });
  assert.equal(fs.existsSync(own), false);
  assert.deepEqual(foreign.map(fs.existsSync), [true, true]);
  if (process.platform !== "win32")
    assert.equal(fs.lstatSync(link).isSymbolicLink(), true);

  const rollback = path.join(root, "rollback");
  const old = writeObject(rollback, "20", now - 30_000);
  const marker = path.join(rollback, ".ttsc-gc");
  const external = path.join(root, "external-marker");
  const future = `${now + 24 * 60 * 60 * 1_000}\n`;
  fs.writeFileSync(external, future);
  fs.linkSync(external, marker);
  const externalTimestamp = fs.statSync(external, { bigint: true }).mtimeNs;
  prune(rollback, {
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
