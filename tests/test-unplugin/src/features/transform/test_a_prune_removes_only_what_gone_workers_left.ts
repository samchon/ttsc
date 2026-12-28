import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ProcessOwner } from "../../../../../packages/unplugin/src/core/transform/utils/ProcessOwner";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createSharedCompileStore } from "../../internal/shared-compile/createSharedCompileStore";

/**
 * Verifies a prune removes the locks and half files of workers that are gone,
 * and leaves for a day what belongs to a worker it cannot ask about.
 *
 * A killed worker cleans up nothing. A process of another table is absent here
 * even while it runs, so only the age of its files tells
 * (samchon/ttsc#2521).
 *
 * 1. Leave locks and half files of a gone, a living and a foreign worker, and
 *    locks without an owner, some an hour and some two days old.
 * 2. Publish, and compare what remains.
 * 3. Remove the held locks, which keep every payload as it is, and publish
 *    again.
 *
 * @evidence contracts/testing.md#behavioral-verification A real publication prunes a real store, and the files that remain are compared.
 * @evidence contracts/testing.md#independent-expectations The limit is the documented day. The test wrote each owner and each date, and the system tells which process is gone.
 * @evidence contracts/testing.md#distinguishing-cases A gone, a living, a foreign and no owner, locks against half files, both folders of a store, and an hour against two days.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary store. An id above every system's limit stands for the gone worker. No process runs.
 */
export async function test_a_prune_removes_only_what_gone_workers_left(): Promise<void> {
  const store = createSharedCompileStore();
  const identity = "a".repeat(32);
  const state = "5".repeat(32);
  await store.publish(identity, state);
  const dead = 0x7fffffff;
  assert.throws(() => process.kill(dead, 0), { code: "ESRCH" });
  const foreign = ProcessOwner.format({
    hostname: "elsewhere",
    pid: dead,
    scope: "another table",
  });
  const age = (file: string, hours: number): string => {
    const date = new Date(Date.now() - hours * 3_600_000);
    fs.utimesSync(file, date, date);
    return file;
  };
  let count = 0;
  const lock = (owner: string | undefined, hours = 0): string => {
    const state = String(count++).padStart(32, "0");
    const folder = store.lock("b".repeat(32), state);
    fs.mkdirSync(folder);
    if (owner !== undefined)
      fs.writeFileSync(path.join(folder, "owner"), owner);
    return age(folder, hours);
  };
  /** A half file names its writer: `<publication>.<owner>.<uuid>.tmp`. */
  const half = (
    owner: number | string,
    hours = 0,
    folder = store.directory,
  ): string => {
    const name = `${"9".repeat(32)}-${"8".repeat(32)}.json`;
    const file = path.join(folder, `${name}.${owner}.${count++}.tmp`);
    fs.writeFileSync(file, "{");
    return age(file, hours);
  };
  const payloads = path.dirname(store.payload("any"));
  const locks = {
    gone: lock(`${dead}:gone`),
    living: lock(`${process.pid}:here`),
    foreign: lock(`${foreign}:there`, 1),
    "foreign, old": lock(`${foreign}:there`, 48),
    nobody: lock(undefined, 1),
    "nobody, old": lock(undefined, 48),
  };
  const files = {
    gone: half(dead),
    living: half(process.pid, 1),
    foreign: half(foreign, 1),
    "foreign, old": half(foreign, 48),
    "foreign payload": half(foreign, 1, payloads),
    "foreign payload, old": half(foreign, 48, payloads),
  };
  const use = store.use(`${identity}-${state}.${foreign}`);
  fs.writeFileSync(use, "");
  const kept = (paths: Record<string, string>): string[] =>
    Object.keys(paths).filter((name) => fs.existsSync(paths[name]!));

  const ledger = new TestFailureLedger();
  await store.publish("c".repeat(32), state);
  ledger.row("the locks", () =>
    assert.deepEqual(kept(locks), ["living", "foreign", "nobody"]),
  );
  ledger.row("the half files of a gone and a living worker", () =>
    assert.deepEqual(
      kept({ gone: files.gone, living: files.living }),
      ["living"],
      "however long ago it began, a living worker finishes its own",
    ),
  );
  for (const folder of Object.values(locks))
    fs.rmSync(folder, { force: true, recursive: true });
  await store.publish("c".repeat(32), state);
  ledger.row("every half file", () =>
    assert.deepEqual(kept(files), ["living", "foreign", "foreign payload"]),
  );
  ledger.row("the use by a foreign worker", () =>
    assert.equal(fs.existsSync(use), true),
  );
  ledger.throwIfFailed("what a prune removes");
}
