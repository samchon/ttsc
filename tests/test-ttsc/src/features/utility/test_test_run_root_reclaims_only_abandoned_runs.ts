import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestRunRoot } from "../../../../utils/src/TestRunRoot";

/**
 * Verifies a test run owns one temporary root and the fixtures it allocates
 * elsewhere, which it, or the next run after its owner dies, removes.
 *
 * 1. Bind a run, list a fixture outside its root, and let it exit.
 * 2. Kill a run with two such fixtures, one of them replaced since, and sweep
 *    while its owner still runs and after it is gone.
 * 3. Retain an allocation in a root and one outside, and sweep after the exit.
 * 4. Sweep roots without an owner, with an unreadable one and with this process's
 *    own, beside a foreign folder, and bind a descendant that inherits.
 *
 * @evidence contracts/testing.md#behavioral-verification The real functions allocate, record and remove real folders; the case plays the process table and the exit event.
 * @evidence contracts/testing.md#independent-expectations Each run states which owner lives, so the survivors follow from the documented rule: a root goes with its owner unless retained, and with the next run otherwise.
 * @evidence contracts/testing.md#distinguishing-cases A live, a dead, an own, an unreadable and a missing owner differ, as do a fresh and an old root without one, an exit with and without a retention, a retention the run never allocated, and a fixture against its replacement.
 * @evidence contracts/testing.md#execution-ownership An in-process unit on a parent folder of its own. The probe of a real process belongs to test_process_probe_reads_every_kernel_answer.
 */
export function test_test_run_root_reclaims_only_abandoned_runs(): void {
  const parent = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-sweep-fixture-"),
  );
  const outside = path.join(parent, "outside");
  fs.mkdirSync(outside);
  const running = new Set<number>();
  let last = 100;
  const start = (inherited: NodeJS.ProcessEnv = {}) => {
    const pid = ++last;
    running.add(pid);
    const env: NodeJS.ProcessEnv = { ...inherited };
    const listeners: (() => void)[] = [];
    const root = TestRunRoot.bind(env, parent, {
      pid,
      isRunning: (other) => running.has(other),
      onExit: (release) => void listeners.push(release),
    });
    return {
      pid,
      env,
      root,
      listeners,
      kill: () => void running.delete(pid),
      exit: () => {
        for (const release of listeners) release();
        running.delete(pid);
      },
      allocate: (name: string, folder = outside): string => {
        const location = path.join(folder, name);
        fs.mkdirSync(location);
        fs.writeFileSync(path.join(location, "input.txt"), name);
        const { dev, ino, birthtimeNs } = fs.lstatSync(location, {
          bigint: true,
        });
        TestRunRoot.recordAllocation({ location, dev, ino, birthtimeNs }, env);
        return location;
      },
    };
  };
  const survivors = (): string[] => fs.readdirSync(outside).sort();

  const ordinary = start();
  assert.equal(path.dirname(ordinary.root), parent);
  assert.match(path.basename(ordinary.root), /^ttsc-run-/);
  assert.deepEqual(ordinary.env, {
    [TestRunRoot.ENV]: ordinary.root,
    TEMP: ordinary.root,
    TMP: ordinary.root,
    TMPDIR: ordinary.root,
  });
  ordinary.allocate("ordinary");
  ordinary.allocate("inside", ordinary.root);
  assert.equal(
    fs
      .readFileSync(path.join(ordinary.root, "allocated.jsonl"), "utf8")
      .split("\n").length,
    2,
    "only the fixture outside the root is listed",
  );
  ordinary.exit();
  assert.equal(fs.existsSync(ordinary.root), false);
  assert.deepEqual(survivors(), []);

  const killed = start();
  killed.allocate("killed");
  const replaced = killed.allocate("replaced");
  fs.renameSync(replaced, path.join(parent, "original"));
  fs.mkdirSync(replaced);
  start().exit();
  assert.equal(fs.existsSync(killed.root), true, "its owner still runs");
  assert.deepEqual(survivors(), ["killed", "replaced"]);
  killed.kill();
  start().exit();
  assert.equal(fs.existsSync(killed.root), false);
  assert.deepEqual(survivors(), ["replaced"], "another folder took the path");
  assert.equal(fs.existsSync(path.join(parent, "original")), true);

  for (const place of ["inside", "outside"] as const) {
    const retaining = start();
    const kept = retaining.allocate(
      "kept",
      place === "inside" ? retaining.root : outside,
    );
    // What a run never allocated cannot keep its root.
    TestRunRoot.recordRetention(replaced, "foreign", retaining.env);
    TestRunRoot.recordRetention(kept, "a reader\n may remain", retaining.env);
    retaining.exit();
    assert.equal(
      fs.readFileSync(path.join(retaining.root, "retained.log"), "utf8"),
      `${kept}\ta reader may remain\n`,
    );
    assert.equal(fs.existsSync(kept), true);
    start().exit();
    assert.equal(fs.existsSync(retaining.root), false);
    assert.equal(fs.existsSync(kept), false);
  }
  const unrelated = start();
  TestRunRoot.recordRetention(replaced, "foreign", unrelated.env);
  unrelated.exit();
  assert.equal(fs.existsSync(unrelated.root), false);

  const seed = (name: string, owner?: string, age = 0): void => {
    const root = path.join(parent, name);
    fs.mkdirSync(root);
    if (owner !== undefined)
      fs.writeFileSync(path.join(root, "owner.pid"), owner);
    const time = Date.now() / 1_000 - age;
    fs.utimesSync(root, time, time);
  };
  seed("ttsc-run-dead", "1");
  seed("ttsc-run-fresh");
  seed("ttsc-run-within", undefined, 3_000);
  seed("ttsc-run-old", undefined, 4_000);
  seed("ttsc-run-unreadable", "none");
  seed("ttsc-run-partial", "");
  seed("ttsc-other", "1", 4_000);
  fs.writeFileSync(path.join(parent, "ttsc-run-file"), "");
  const sweeping = start();
  // A process id can be used again, also by the process that sweeps.
  seed("ttsc-run-own", String(sweeping.pid));
  running.delete(sweeping.pid);
  TestRunRoot.sweep(parent, {
    pid: sweeping.pid,
    isRunning: (pid) => running.has(pid),
    onExit: () => assert.fail("a sweep owns nothing"),
  });
  assert.deepEqual(
    fs
      .readdirSync(parent)
      .filter((name) => name !== path.basename(sweeping.root))
      .sort(),
    [
      "original",
      "outside",
      "ttsc-other",
      "ttsc-run-file",
      "ttsc-run-fresh",
      "ttsc-run-own",
      "ttsc-run-partial",
      "ttsc-run-unreadable",
      "ttsc-run-within",
    ],
  );

  const descendant = start(sweeping.env);
  assert.equal(descendant.root, sweeping.root);
  assert.deepEqual(descendant.env, sweeping.env);
  assert.deepEqual(descendant.listeners, []);
  descendant.exit();
  assert.equal(fs.existsSync(sweeping.root), true);
  sweeping.exit();
  assert.equal(fs.existsSync(sweeping.root), false);

  // Without a run root nothing is recorded, and no parent is nothing to sweep.
  TestRunRoot.recordRetention(outside, "nobody", {});
  TestRunRoot.sweep(path.join(parent, "absent"));
}
