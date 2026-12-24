import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { LockHolder } from "../../../../../packages/ttsc/src/internal/LockHolder";
import { LockRecord } from "../../../../../packages/ttsc/src/internal/LockRecord";
import { acquireDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/acquireDependencyBuildLock";
import { inspectDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/inspectDependencyBuildLock";
import { reclaimDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/reclaimDependencyBuildLock";
import { releaseDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/releaseDependencyBuildLock";
import { acquirePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/acquirePluginBuildLock";
import { inspectPluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/inspectPluginBuildLock";
import { reclaimPluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/reclaimPluginBuildLock";
import { releasePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/releasePluginBuildLock";
import { TestProject } from "../../../../utils/src/TestProject";
import { expireTimer } from "../../../../utils/src/internal/expireTimer";

/**
 * Verifies lock admission: a live generation denies a second acquisition until
 * its real owner releases. Portable errno classification is covered directly in
 * test_plugin_lock_protocol_initialization_preserves_existing_layouts.
 *
 * 1. Acquire each protocol's lease and assert a second acquisition is denied.
 *    Release each holder in finally. Assert each protocol admits a new lease
 *    and release those controls.
 * 2. Retire a plugin generation, then reject its stale release/reclaim and a
 *    vanished legacy fence while a successor remains active.
 * 3. Let a successor take the lock between the two looks of one observation, and
 *    require the successor. An id that stays invalid is refused. Then let the
 *    generation, or the whole root, vanish while an observer writes its record:
 *    the lock is released, and no candidate stays.
 * 4. In both protocols, end the interval of a holder that lets its event loop run:
 *    its signs are renewed without a thread (samchon/ttsc#2896), and the
 *    release ends the interval. Let a blocked holder's signs be renewed by one
 *    thread, then require a holder whose pid runs again as another process to be
 *    abandoned (samchon/ttsc#2245), and its file not to stay open. A holder
 *    without a thread withdraws the promise of signs. In both protocols, empty
 *    the records of a held generation as a power loss does. Two observers must
 *    agree on its fence, the key must be free after one reclamation, and the
 *    other must not touch the successor (samchon/ttsc#2297).
 *
 * @evidence contracts/testing.md#behavioral-verification Actual plugin and dependency lock admission return null while a live generation occupies current, then admit post-release leases. Plugin-only reclamation retires one observed generation; its delayed release and second captured fence cannot retire the successor. A removed legacy path's fence likewise leaves a v3 successor active.
 * @evidence contracts/testing.md#independent-expectations Owning leases establish current occupancy. Literal true/false retirement results, exact successor fence, released classification and both retained generation paths distinguish ownership from pathname reuse. A real current-PID legacy record establishes the separate namespace input; no filesystem errors are injected.
 * @evidence contracts/testing.md#distinguishing-cases Both protocols cover occupied and released current. Plugin-only rows cover two captured fences, stale finalizer/reclaimer denial, normal successor release and legacy disappearance before v3 acquisition. A holder file that is held, missing or free, with one live pid, separates the holder from a later process. Either record or both are emptied, without contents or with NUL bytes. These ordered same-process rows do not prove two-process contention, departed-owner classification, worker barriers/close or single artifact publication/reuse. The source classifier unit separately owns errno distinctions.
 * @evidence contracts/testing.md#execution-ownership This named source unit imports the authored plugin/dependency lock owners and exercises admission/release directly over distinct temporary paths. No child process, native producer or consumer installation runs; both initial and control leases are released in finally.
 */
export async function test_build_locks_deny_a_second_acquisition_until_the_live_holder_releases(): Promise<void> {
  const root = TestProject.tmpdir("ttsc-lock-contended-rename-");
  // 4. These rows come first, because the oldest interval is the one that ends:
  // the second lock gets its turn only once the release ended the first one's.
  // Both are held from the start, so they never share a descriptor.
  const idle = (["plugin", "dependency"] as const).map((protocol) => {
    const lock = path.join(root, `idle-${protocol}.lock`);
    const plugin = protocol === "plugin" ? acquirePluginBuildLock(lock) : null;
    const lease = plugin ?? acquireDependencyBuildLock(lock);
    assert.ok(lease);
    return { lease, lock, plugin, protocol };
  });
  for (const { lease, lock, plugin, protocol } of idle) {
    const directory = plugin === null ? lock : `${lock}.v3`;
    const signs = path.join(directory, `holder-${lease.generation}`);
    fs.utimesSync(signs, new Date(0), new Date(0));
    await expireTimer(5_000);
    assert.ok(fs.statSync(signs).mtimeMs > 1_000, protocol);
    let threads = 0;
    LockHolder.sustain(directory, lease.generation, () => {
      ++threads;
      return () => undefined;
    });
    assert.equal(threads, 1, "no thread renewed the lock before");
    assert.equal(
      plugin === null
        ? releaseDependencyBuildLock(lock, lease)
        : releasePluginBuildLock(lock, plugin),
      true,
    );
  }

  const pluginLock = path.join(root, "plugin.lock");
  const dependencyLock = path.join(root, "dependency.lock");
  const pluginHolder = acquirePluginBuildLock(pluginLock);
  let dependencyHolder: ReturnType<typeof acquireDependencyBuildLock> = null;
  try {
    assert.notEqual(pluginHolder, null);
    dependencyHolder = acquireDependencyBuildLock(dependencyLock);
    assert.notEqual(dependencyHolder, null);
    assert.equal(acquirePluginBuildLock(pluginLock), null);
    assert.equal(acquireDependencyBuildLock(dependencyLock), null);
  } finally {
    try {
      if (pluginHolder !== null)
        releasePluginBuildLock(pluginLock, pluginHolder);
    } finally {
      if (dependencyHolder !== null)
        releaseDependencyBuildLock(dependencyLock, dependencyHolder);
    }
  }
  const pluginControl = acquirePluginBuildLock(pluginLock);
  let dependencyControl: ReturnType<typeof acquireDependencyBuildLock> = null;
  try {
    assert.notEqual(pluginControl, null);
    dependencyControl = acquireDependencyBuildLock(dependencyLock);
    assert.notEqual(dependencyControl, null);
  } finally {
    try {
      if (pluginControl !== null)
        releasePluginBuildLock(pluginLock, pluginControl);
    } finally {
      if (dependencyControl !== null)
        releaseDependencyBuildLock(dependencyLock, dependencyControl);
    }
  }

  const fencedLock = path.join(root, "fenced-plugin.lock");
  const original = acquirePluginBuildLock(fencedLock);
  assert.notEqual(original, null);
  if (original === null) assert.fail("expected original plugin lease");
  let successor: ReturnType<typeof acquirePluginBuildLock> = null;
  try {
    const first = inspectPluginBuildLock(fencedLock);
    const second = inspectPluginBuildLock(fencedLock);
    assert.equal(first.state, "active");
    assert.equal(second.state, "active");
    if (first.state !== "active" || second.state !== "active")
      assert.fail("expected two captured active plugin fences");
    const originalFence = { protocol: "v3", generation: original.generation };
    assert.deepEqual(first.fence, originalFence);
    assert.deepEqual(second.fence, originalFence);
    assert.equal(reclaimPluginBuildLock(fencedLock, first.fence), true);
    successor = acquirePluginBuildLock(fencedLock);
    assert.notEqual(successor, null);
    if (successor === null) assert.fail("expected plugin successor");
    assert.notEqual(successor.generation, original.generation);
    assert.equal(releasePluginBuildLock(fencedLock, original), false);
    assert.equal(reclaimPluginBuildLock(fencedLock, second.fence), false);
    const current = inspectPluginBuildLock(fencedLock);
    assert.equal(current.state, "active");
    assert.deepEqual(current.state === "active" ? current.fence : null, {
      protocol: "v3",
      generation: successor.generation,
    });
    assert.equal(releasePluginBuildLock(fencedLock, successor), true);
    assert.deepEqual(inspectPluginBuildLock(fencedLock), { state: "released" });
    for (const generation of [original.generation, successor.generation])
      assert.equal(
        fs.existsSync(path.join(`${fencedLock}.v3`, "retired", generation)),
        true,
      );
  } finally {
    try {
      releasePluginBuildLock(fencedLock, original);
    } finally {
      if (successor !== null) releasePluginBuildLock(fencedLock, successor);
    }
  }

  // A generation retires while an observer reads its id, and a successor takes
  // its place before the observer asks whether the path is still there.
  const succeeded = path.join(root, "succeeded-plugin.lock");
  const leaving = acquirePluginBuildLock(succeeded);
  assert.ok(leaving);
  let next: ReturnType<typeof acquirePluginBuildLock> = null;
  const between = inspectPluginBuildLock(succeeded, false, 0, (directory) => {
    if (next !== null) return LockRecord.generation(directory);
    assert.equal(releasePluginBuildLock(succeeded, leaving), true);
    next = acquirePluginBuildLock(succeeded);
    return null;
  });
  assert.ok(next);
  assert.deepEqual(between.state === "active" ? between.fence : between, {
    protocol: "v3",
    generation: (next as { generation: string }).generation,
  });
  fs.writeFileSync(
    path.join(`${succeeded}.v3`, "current", "generation"),
    "no generation id",
  );
  assert.throws(
    () => inspectPluginBuildLock(succeeded),
    /has no valid generation/,
  );

  // The holder releases while an observer stands between making its record's
  // directory and writing the record. A collector can remove the root as well.
  for (const collected of [false, true]) {
    const vanishing = path.join(root, `vanishing-${collected}-plugin.lock`);
    const holder = acquirePluginBuildLock(vanishing);
    assert.ok(holder);
    let steps = 0;
    const seen = inspectPluginBuildLock(vanishing, false, 0, undefined, () => {
      ++steps;
      assert.equal(releasePluginBuildLock(vanishing, holder), true);
      if (collected) fs.rmSync(`${vanishing}.v3`, { recursive: true });
      return {};
    });
    assert.deepEqual(seen, { state: "released" }, `collected: ${collected}`);
    assert.equal(steps, 1);
    const left = fs.readdirSync(collected ? root : `${vanishing}.v3`);
    for (const name of left)
      assert.doesNotMatch(name, /^(observer-candidate|vanishing-true)-/);
  }

  const legacyLock = path.join(root, "legacy-plugin.lock");
  fs.mkdirSync(legacyLock);
  fs.writeFileSync(
    path.join(legacyLock, "owner.json"),
    JSON.stringify({
      hostname: os.hostname(),
      pid: process.pid,
      startedAt: new Date().toISOString(),
    }),
    "utf8",
  );
  const legacy = inspectPluginBuildLock(legacyLock);
  assert.equal(legacy.state, "active");
  if (legacy.state !== "active") assert.fail("expected active legacy owner");
  assert.equal(legacy.fence.protocol, "legacy");
  // This owned fixture models normal legacy pathname removal, not process exit.
  fs.rmSync(legacyLock, { recursive: true });
  const legacySuccessor = acquirePluginBuildLock(legacyLock);
  assert.notEqual(legacySuccessor, null);
  if (legacySuccessor === null)
    assert.fail("expected v3 successor after legacy removal");
  try {
    assert.equal(reclaimPluginBuildLock(legacyLock, legacy.fence), false);
    const current = inspectPluginBuildLock(legacyLock);
    assert.equal(current.state, "active");
    assert.deepEqual(current.state === "active" ? current.fence : null, {
      protocol: "v3",
      generation: legacySuccessor.generation,
    });
    assert.equal(releasePluginBuildLock(legacyLock, legacySuccessor), true);
    assert.deepEqual(inspectPluginBuildLock(legacyLock), { state: "released" });
  } finally {
    releasePluginBuildLock(legacyLock, legacySuccessor);
  }

  // Here this process stands for a later one that received the holder's pid.
  // Linux tells them apart by the start time, the others by the file only the
  // holder kept open.
  const turn = new Int32Array(new SharedArrayBuffer(4));
  for (const protocol of ["plugin", "dependency"] as const) {
    const lock = path.join(root, `reused-${protocol}.lock`);
    const plugin = protocol === "plugin" ? acquirePluginBuildLock(lock) : null;
    const lease = plugin ?? acquireDependencyBuildLock(lock);
    assert.ok(lease);
    const directory = plugin === null ? lock : `${lock}.v3`;
    const inspect = (): string =>
      (plugin === null
        ? inspectDependencyBuildLock(lock, Date.now())
        : inspectPluginBuildLock(lock)
      ).state;
    assert.equal(inspect(), "active");

    // A holder about to block this thread is kept alive by another one.
    const signs = path.join(directory, `holder-${lease.generation}`);
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(signs, past, past);
    const before = fs.statSync(signs).mtimeMs;
    LockHolder.sustain(directory, lease.generation);
    while (fs.statSync(signs).mtimeMs === before) Atomics.wait(turn, 0, 0, 1);
    LockHolder.sustain(directory, lease.generation, () =>
      assert.fail("the signs are renewed already"),
    );

    LockHolder.drop(directory, lease.generation);
    assert.equal(fs.existsSync(signs), false);
    assert.equal(inspect(), "active", "a missing file proves nothing");
    if (process.platform === "linux") {
      const file = path.join(directory, "current", "owner.json");
      const owner = JSON.parse(fs.readFileSync(file, "utf8")) as object;
      fs.writeFileSync(file, JSON.stringify({ ...owner, start: "1" }));
    } else fs.writeFileSync(signs, "signs\n");
    assert.equal(inspect(), "abandoned", protocol);
    // A file the look left open could not be opened exclusively (`O_EXLOCK`).
    if (process.platform !== "linux")
      fs.closeSync(
        fs.openSync(
          signs,
          fs.constants.O_RDWR |
            (process.platform === "win32"
              ? 0x10000000
              : 0x20 | fs.constants.O_NONBLOCK),
        ),
      );
    assert.equal(
      plugin === null
        ? releaseDependencyBuildLock(lock, lease)
        : releasePluginBuildLock(lock, plugin),
      true,
    );
    assert.equal(fs.existsSync(signs), false);
  }

  // Without a thread nobody renews the signs, so the file promises none.
  const threadless = path.join(root, "threadless.lock");
  const unrenewed = acquireDependencyBuildLock(threadless);
  assert.ok(unrenewed);
  const promise = (): number =>
    fs.statSync(path.join(threadless, `holder-${unrenewed.generation}`)).size;
  assert.notEqual(promise(), 0);
  LockHolder.sustain(threadless, unrenewed.generation, () => undefined);
  assert.equal(promise(), 0);
  assert.equal(releaseDependencyBuildLock(threadless, unrenewed), true);

  // A power loss keeps the published names and loses what was in the files.
  for (const protocol of ["plugin", "dependency"] as const)
    for (const [name, records] of [
      ["generation", { generation: "" }],
      ["owner", { "owner.json": "\0\0" }],
      ["both", { generation: "\0", "owner.json": "" }],
    ] as const) {
      const label = `emptied ${name} of the ${protocol} lock`;
      const lock = path.join(root, `emptied-${name}-${protocol}.lock`);
      const plugin = protocol === "plugin";
      const directory = plugin ? `${lock}.v3` : lock;
      const acquire = (): { generation: string } | null =>
        plugin
          ? acquirePluginBuildLock(lock)
          : acquireDependencyBuildLock(lock);
      const inspect = () =>
        plugin
          ? inspectPluginBuildLock(lock)
          : inspectDependencyBuildLock(lock, Date.now());
      const reclaim = (generation: string): boolean =>
        plugin
          ? reclaimPluginBuildLock(lock, { protocol: "v3", generation })
          : reclaimDependencyBuildLock(lock, { generation });

      const crashed = acquire();
      assert.ok(crashed);
      LockHolder.drop(directory, crashed.generation);
      for (const [file, contents] of Object.entries(records))
        fs.writeFileSync(path.join(directory, "current", file), contents);
      if (plugin) fs.writeFileSync(path.join(directory, "protocol-v3"), "");
      const first = inspect();
      const second = inspect();
      assert.ok(first.state === "abandoned", label);
      assert.deepEqual(second, first, label);
      assert.equal(reclaim(first.fence.generation), true, label);
      const next = acquire();
      assert.ok(next, label);
      assert.equal(reclaim(first.fence.generation), false, label);
      assert.equal(inspect().state, "active", label);
      assert.equal(reclaim(next.generation), true, label);
    }
}
