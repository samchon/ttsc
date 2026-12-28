import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ProcessOwner } from "../../../../../packages/unplugin/src/core/transform/utils/ProcessOwner";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredStateLock } from "../../internal/shared-compile/AuthoredStateLock";
import { createSharedCompileStore } from "../../internal/shared-compile/createSharedCompileStore";

/**
 * Verifies a prune removes the locks and half files of workers that are gone,
 * and leaves for a day what belongs to a worker it cannot ask about.
 *
 * A killed worker cleans up nothing. A process of another table is absent here
 * even while it runs, so only the age of its files tells
 * (samchon/ttsc#2521).
 *
 * 1. Leave locks and half files of a gone, a living and a foreign worker,
 *    directories that no lock uses any more, and links with the names of
 *    locks. Some are an hour and some two days old.
 * 2. Publish, and compare what remains.
 * 3. Release the held locks, which keep every payload as it is, and publish
 *    again.
 *
 * @evidence contracts/testing.md#behavioral-verification A real publication prunes a real store, and the files that remain are compared.
 * @evidence contracts/testing.md#independent-expectations The limit is the documented day. The test wrote each owner and each date, and the system tells which process is gone.
 * @evidence contracts/testing.md#distinguishing-cases A gone, a living and a foreign owner, held locks against directories of earlier versions and links, locks against half files, both folders of a store, and an hour against two days. A holder without a name is owned by test_directory_lock_ends_a_holder_by_the_silence_it_allows.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary store. An id above every system's limit stands for the gone worker. No process and no timer runs.
 */
export async function test_a_prune_removes_only_what_gone_workers_left(): Promise<void> {
  const store = createSharedCompileStore();
  const identity = "a".repeat(32);
  const other = "b".repeat(32);
  const state = "5".repeat(32);
  await store.publish(identity, state);
  const dead = AuthoredStateLock.ABSENT_PID;
  assert.throws(() => process.kill(dead, 0), { code: "ESRCH" });
  const stranger = { hostname: "elsewhere", pid: dead, scope: "another table" };
  const foreign = ProcessOwner.format(stranger);
  const ago = (hours: number): Date => new Date(Date.now() - hours * 3_600_000);
  const age = (file: string, hours: number): string => {
    fs.utimesSync(file, ago(hours), ago(hours));
    return file;
  };
  let count = 0;
  const releases: (() => void)[] = [];
  const lock = async (
    owner: Record<string, unknown>,
    hours = 0,
  ): Promise<string> => {
    const state = String(count++).padStart(32, "0");
    const claim = await store.refuse(other, state, {
      repeat: () => () => undefined,
    });
    assert.ok(claim?.kind === "compile");
    releases.push(claim.release);
    const folder = store.lock(other, state);
    AuthoredStateLock.rewrite(folder, owner);
    age(AuthoredStateLock.sign(folder), hours);
    age(path.join(folder, "current", "owner.json"), hours);
    return folder;
  };
  /** A directory that no lock of this version uses. */
  const left = (suffix: string, hours: number): string => {
    const folder = path.join(store.directory, `${other}-${count++}${suffix}`);
    fs.mkdirSync(path.join(folder, "content"), { recursive: true });
    return age(folder, hours);
  };
  /** A link with the name of a lock, and the content behind it. */
  const link = (suffix: string): string => {
    const target = TestProject.tmpdir("ttsc-unplugin-prune-target-");
    const content = path.join(target, "content");
    fs.mkdirSync(content);
    age(target, 48);
    const file = path.join(store.directory, `${other}-${count++}${suffix}`);
    fs.symlinkSync(target, file, "junction");
    fs.lutimesSync(file, ago(48), ago(48));
    return path.join(file, "content");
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
    gone: await lock({ pid: dead }),
    living: await lock({}),
    foreign: await lock(stranger, 1),
    "foreign, old": await lock(stranger, 48),
  };
  const directories = {
    earlier: left(".lock", 1),
    "earlier, old": left(".lock", 48),
    "moved aside, old": left(`.lock.${dead}.0.retired`, 48),
    unfinished: left(".lock.v3.candidate-0a", 1),
    "unfinished, old": left(".lock.v3.candidate-0b", 48),
    "a link": link(".lock.v3"),
    "a link, earlier": link(".lock"),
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
  ledger.row("the locks that are held", () =>
    assert.deepEqual(
      Object.entries(locks)
        .filter(([, folder]) => AuthoredStateLock.holder(folder) !== undefined)
        .map(([name]) => name),
      ["living", "foreign"],
    ),
  );
  ledger.row("the directory of a gone worker", () =>
    assert.equal(fs.existsSync(locks.gone), false),
  );
  ledger.row("what no lock uses", () =>
    assert.deepEqual(kept(directories), [
      "earlier",
      "unfinished",
      "a link",
      "a link, earlier",
    ]),
  );
  ledger.row("the half files of a gone and a living worker", () =>
    assert.deepEqual(
      kept({ gone: files.gone, living: files.living }),
      ["living"],
      "however long ago it began, a living worker finishes its own",
    ),
  );
  for (const release of releases) release();
  ledger.row("the locks after their release", () =>
    assert.deepEqual(kept(locks), []),
  );
  await store.publish("c".repeat(32), state);
  ledger.row("every half file", () =>
    assert.deepEqual(kept(files), ["living", "foreign", "foreign payload"]),
  );
  ledger.row("the use by a foreign worker", () =>
    assert.equal(fs.existsSync(use), true),
  );
  ledger.throwIfFailed("what a prune removes");
}
