import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { resolveSafeCacheCleanupTargets } from "../../../../../packages/ttsc/src/internal/resolveSafeCacheCleanupTargets";
import { ProcessOwnedDirectory } from "../../../../../packages/ttsc/src/launcher/internal/runtime/ProcessOwnedDirectory";
import { claimRuntimeProjectDirectory } from "../../../../../packages/ttsc/src/launcher/internal/runtime/claimRuntimeProjectDirectory";
import { resolveRuntimeCleanTargets } from "../../../../../packages/ttsc/src/launcher/internal/runtime/resolveRuntimeCleanTargets";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies runtime cleanup keeps one physical run index through a link change.
 *
 * An index can be a symlink or junction. Reading an owner through its lexical
 * spelling and resolving the deletion target later lets a retarget select a
 * different same-named run. Both default clean and next-run sweeping must pin
 * the index before inspecting any owner.
 *
 * 1. Plan default clean against an index holding a dead and a live run, then
 *    retarget the index and assert the deletion target remains the original.
 * 2. Retarget another index just after its directory is listed for sweeping.
 * 3. Assert the original dead run is swept and the victim's data survives.
 * 4. Claim a run through a linked index and retarget the index: the run knows its
 *    physical path, so it ends there. An index outside the cache is refused.
 *
 * @evidence contracts/testing.md#behavioral-verification resolveRuntimeCleanTargets and resolveSafeCacheCleanupTargets must retain the original physical stale target; ProcessOwnedDirectory.sweep must delete the original stale run while preserving victim bytes after retargeting.
 * @evidence contracts/testing.md#independent-expectations The native probe must answer ESRCH for a pid the system gives to no process; the current PID is independently probed live. Literal original paths and victim bytes define expectations independently of the product's ownership classifier.
 * @evidence contracts/testing.md#distinguishing-cases The clean plan retains a live sibling while selecting a dead sibling; a separate sweep retargets immediately after listing and must not follow the alias to a same-named victim.
 * @evidence contracts/testing.md#execution-ownership This matching source-unit entry imports authored owners directly. It starts no process. The supported sweep selection callback retargets only the fixture alias after enumeration. Native junction/symlink preparation failures are not skipped or claimed as product failures; TestProject owns temporary cleanup.
 */
export function test_runtime_cleanup_pins_a_retargeted_run_index(): void {
  const root = TestProject.tmpdir("ttsx-run-index-retarget-");
  const project = path.join(root, "project");
  const cache = path.join(root, "cache");
  const runs = path.join(cache, "ttsx", "project");
  const original = path.join(root, "original");
  const victim = path.join(root, "victim");
  const deadPid = ABSENT_PID;
  assert.throws(() => process.kill(deadPid, 0), { code: "ESRCH" });
  process.kill(process.pid, 0);
  const failures: Error[] = [];
  const check = (name: string, verify: () => void): void => {
    try {
      verify();
    } catch (cause) {
      failures.push(new Error(name, { cause }));
    }
  };
  check("default clean retarget scenario", () => {
    fs.mkdirSync(project);
    fs.mkdirSync(path.dirname(runs), { recursive: true });
    recordOwner(path.join(original, "stale"), deadPid);
    recordOwner(path.join(original, "live"), process.pid);
    recordOwner(path.join(victim, "stale"), process.pid);
    fs.writeFileSync(path.join(victim, "stale", "keep.txt"), "victim");
    fs.symlinkSync(original, runs, linkKind());

    const plan = resolveRuntimeCleanTargets(cache);
    check("live sibling retained", () => {
      assert.equal(plan.kept.length, 1);
      assert.deepEqual(plan.kept, [
        path.join(fs.realpathSync.native(original), "live"),
      ]);
    });
    replaceLink(runs, victim);
    const safe = resolveSafeCacheCleanupTargets(project, plan.targets);
    const originalTarget = path.join(fs.realpathSync.native(original), "stale");
    const plannedCorrectly = safe.some(
      (target) => target.path === originalTarget,
    );
    check("physical cleanup target preserved", () =>
      assert.equal(
        plannedCorrectly,
        true,
        `clean selected ${safe.map((target) => target.path).join(", ")}`,
      ),
    );
  });

  check("sweep after-enumeration retarget scenario", () => {
    const sweepAlias = path.join(root, "sweep-alias");
    const sweepOriginal = path.join(root, "sweep-original");
    const sweepVictim = path.join(root, "sweep-victim");
    recordOwner(path.join(sweepOriginal, "stale"), deadPid);
    recordOwner(path.join(sweepVictim, "stale"), deadPid);
    fs.writeFileSync(path.join(sweepVictim, "stale", "keep.txt"), "victim");
    fs.symlinkSync(sweepOriginal, sweepAlias, linkKind());
    let switched = false;
    ProcessOwnedDirectory.sweep(sweepAlias, () => {
      if (!switched) {
        switched = true;
        replaceLink(sweepAlias, sweepVictim);
      }
      return true;
    });
    check("after-enumeration retarget exercised", () =>
      assert.equal(switched, true, "the sweep retarget was not exercised"),
    );
    check("original abandoned run removed", () =>
      assert.equal(fs.existsSync(path.join(sweepOriginal, "stale")), false),
    );
    check("same-named victim bytes preserved", () =>
      assert.equal(
        fs.readFileSync(path.join(sweepVictim, "stale", "keep.txt"), "utf8"),
        "victim",
      ),
    );
  });

  check("claim through a linked index", () => {
    const runtime = path.join(fs.realpathSync.native(root), "claims");
    const index = path.join(runtime, "project");
    const target = path.join(runtime, "claim-original");
    const other = path.join(runtime, "claim-victim");
    fs.mkdirSync(target, { recursive: true });
    fs.symlinkSync(target, index, linkKind());
    const claimed = claimRuntimeProjectDirectory(runtime, "run");
    assert.equal(claimed, path.join(target, "run"));
    recordOwner(path.join(other, "run"), deadPid);
    fs.writeFileSync(path.join(other, "run", "keep.txt"), "victim");
    replaceLink(index, other);

    // What the claiming run removes is named by the path it was given.
    ProcessOwnedDirectory.relinquish(claimed);
    assert.deepEqual(fs.readdirSync(claimed), []);
    fs.rmSync(claimed, { recursive: true });
    assert.deepEqual(fs.readdirSync(target), []);
    assert.deepEqual(fs.readdirSync(path.join(other, "run")).sort(), [
      "keep.txt",
      `owner-${deadPid}.json`,
    ]);

    const outside = path.join(fs.realpathSync.native(root), "claim-outside");
    recordOwner(path.join(outside, "run"), deadPid);
    replaceLink(index, outside);
    assert.throws(
      () => claimRuntimeProjectDirectory(runtime, "run"),
      /unsafe run index outside its runtime cache/,
    );
    assert.equal(
      fs.existsSync(path.join(outside, "run", `owner-${deadPid}.json`)),
      true,
    );
  });
  if (failures.length)
    throw new AggregateError(
      failures,
      "runtime index retarget assertions failed",
    );
}

function recordOwner(directory: string, pid: number): void {
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(
    path.join(directory, `owner-${pid}.json`),
    JSON.stringify({ hostname: os.hostname(), pid }),
  );
}

function replaceLink(alias: string, target: string): void {
  fs.rmSync(alias, { force: true, recursive: true });
  fs.symlinkSync(target, alias, linkKind());
}

function linkKind(): "dir" | "junction" {
  return process.platform === "win32" ? "junction" : "dir";
}

/** A pid no system gives to a process. */
const ABSENT_PID = 2_147_483_646;
