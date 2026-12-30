import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { AuthoredRuntimeStore } from "../../internal/AuthoredRuntimeStore";

/**
 * Verifies parking in a system runtime cache moves only the run's own output.
 *
 * A saved request names the directories to move. One that was forged, went
 * stale or passes a link could move or delete another run's files.
 *
 * 1. Park and adopt one build beside a forged request, a foreign project and a
 *    hardlinked job, and require their bytes unchanged.
 * 2. Redirect the request and the pending folders by links, and require a build of
 *    its own and nothing written through the links.
 *
 * @evidence contracts/testing.md#behavioral-verification The native store reads real saved requests, parks and adopts the original run's output, and preserves foreign trees and an aliased pending parent.
 * @evidence contracts/testing.md#independent-expectations Authored marker bytes, original coordinates and the number that each build writes distinguish an actual reuse from an uncached build.
 * @evidence contracts/testing.md#distinguishing-cases The run's own request moves while a forged one does not. A linked request folder is met by an adoption and by a fresh build, and a linked pending folder by a third request. A job with a second name is rewritten beside it.
 * @evidence contracts/testing.md#execution-ownership The unit uses an owned temporary tree and removes each junction. It starts no compiler or watcher.
 */
export function test_runtimebuildcache_keeps_system_pending_ownership(): void {
  const store = new AuthoredRuntimeStore();
  const { root, parks } = store;
  const unlink = (link: string): void => {
    if (process.platform === "win32") fs.rmdirSync(link);
    else fs.unlinkSync(link);
  };

  // 1.
  const outsideOutput = store.worker(
    path.join(store.system, "project", "different-run"),
  );
  fs.mkdirSync(outsideOutput, { recursive: true });
  fs.writeFileSync(path.join(outsideOutput, "keep.js"), "another run");
  const first = store.request();
  const { plan } = store.saved(first.emitDir);
  const pending = path.dirname(plan.parked);
  const forgedParked = path.join(pending, `1-1-${crypto.randomUUID()}`);
  fs.writeFileSync(
    path.join(parks, "outside.json"),
    JSON.stringify({
      ...plan,
      outputs: outsideOutput,
      parked: forgedParked,
      job: { ...(plan.job as object), emitDir: outsideOutput },
    }),
  );
  store.park();
  assert.equal(fs.existsSync(first.emitDir), false);
  assert.equal(fs.existsSync(forgedParked), false);
  assert.equal(
    fs.readFileSync(path.join(outsideOutput, "keep.js"), "utf8"),
    "another run",
  );

  const foreign = path.join(pending, "foreign-project");
  fs.mkdirSync(foreign);
  fs.writeFileSync(path.join(foreign, "go.work"), "go 1.24.0\n");
  const adopted = store.request();
  assert.equal(adopted.text, "build 1");
  assert.equal(store.builds, 1);
  assert.equal(
    fs.readFileSync(path.join(foreign, "go.work"), "utf8"),
    "go 1.24.0\n",
  );
  const carry = fs
    .readdirSync(path.dirname(adopted.emitDir))
    .find((name) =>
      name.startsWith(path.basename(adopted.emitDir) + ".parked-"),
    );
  assert.ok(carry);
  const carriedJob = path.join(
    path.dirname(adopted.emitDir),
    carry,
    "job.json",
  );
  const outsideJob = path.join(root, "keep-job.json");
  const originalJob = fs.readFileSync(carriedJob);
  fs.linkSync(carriedJob, outsideJob);
  store.park();
  assert.equal(fs.existsSync(adopted.emitDir), false);
  assert.deepEqual(fs.readFileSync(outsideJob), originalJob);
  const [next] = fs
    .readdirSync(pending)
    .filter((name) => name !== "foreign-project");
  assert.ok(next);
  const stored = path.join(pending, next);
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(stored, "job.json"), "utf8")).recorded,
    true,
  );

  // 2.
  const heldParks = path.join(store.run, "held-parks");
  const outsideParks = path.join(root, "outside-parks");
  fs.mkdirSync(outsideParks);
  for (const [phase, text] of [
    ["adoption", "build 2"],
    ["fresh", "build 3"],
  ]) {
    let linkedParks = false;
    try {
      const refused = store.request({
        replay: () => {
          fs.renameSync(parks, heldParks);
          fs.symlinkSync(outsideParks, parks, "junction");
          linkedParks = true;
          return phase === "fresh" ? "input changed" : undefined;
        },
      });
      assert.equal(linkedParks, true);
      assert.equal(refused.text, text);
      assert.equal(store.parkedText(stored), "build 1");
      assert.deepEqual(fs.readdirSync(outsideParks), []);
    } finally {
      if (linkedParks) unlink(parks);
      if (fs.existsSync(heldParks)) fs.renameSync(heldParks, parks);
    }
  }

  const redirected = path.join(root, "redirected-pending");
  fs.renameSync(pending, redirected);
  const before = fs.readdirSync(redirected).sort();
  fs.symlinkSync(redirected, pending, "junction");
  try {
    const isolated = store.request();
    assert.equal(isolated.text, "build 4");
    store.park();
    assert.equal(
      fs.readFileSync(path.join(isolated.emitDir, "main.js"), "utf8"),
      "build 4",
    );
    assert.deepEqual(fs.readdirSync(redirected).sort(), before);
  } finally {
    unlink(pending);
  }
}
