import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { DirectoryLock } from "../../../../../packages/ttsc/src/system/lock/DirectoryLock";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredLock } from "../../internal/AuthoredLock";

/**
 * Verifies that a lock keeps exactly the retired generations that somebody can
 * still act on.
 *
 * Every retired generation comes from a real acquisition, with its holder and
 * observer records rewritten to name an absent pid, this live process or
 * another host. One that goes too early lets a late rename free a successor.
 * One that stays for good makes the lock grow with every run
 * (samchon/ttsc#2245, samchon/ttsc#2297).
 *
 * 1. Retire generations whose holder or observers are gone, alive, remote,
 *    unreadable or mismatched. Add an alias, a leftover of a removal and an
 *    entry of an unknown name.
 * 2. Release another lease and require the verdict of every entry.
 * 3. End the last observer of a released generation: it goes, although its holder
 *    still runs, because the holder told that it is done.
 * 4. Take and release the lock again and again: the history does not grow.
 *
 * @evidence contracts/testing.md#behavioral-verification The production lock retires and collects on real directories, and the case reads what is left there.
 * @evidence contracts/testing.md#independent-expectations ESRCH establishes that the absent pid ended, and this process proves itself alive. Each verdict follows from the authored records.
 * @evidence contracts/testing.md#distinguishing-cases Each row changes one record: gone, live and remote holders on both sides of a month, gone, live, unreadable and emptied observers, a file where an observer belongs, and records that name another generation or nobody.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary folder and starts no process.
 */
export function test_directory_lock_keeps_the_history_that_somebody_can_use(): void {
  const root = TestProject.tmpdir("ttsc-lock-history-");
  const lock = new DirectoryLock(path.join(root, "entry.lock"), {
    label: "unit lock",
  });
  const current = path.join(lock.directory, "current");
  const retired = path.join(lock.directory, "retired");
  assert.throws(() => process.kill(AuthoredLock.ABSENT_PID, 0), {
    code: "ESRCH",
  });
  const hostname = os.hostname();
  const live = { hostname, pid: process.pid };
  const gone = { hostname, pid: AuthoredLock.ABSENT_PID };
  const remote = { ...gone, hostname: `${hostname}-elsewhere` };

  const record = (directory: string, value: object | string): void => {
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(
      path.join(directory, "owner.json"),
      typeof value === "string" ? value : JSON.stringify(value),
    );
  };
  /** Take the lock, rewrite its records and retire it as another process does. */
  const retire = (row: IRow): string => {
    const { generation } = AuthoredLock.acquire(lock);
    record(
      current,
      typeof row.holder === "string"
        ? row.holder
        : { generation, ...row.holder },
    );
    const written = new Date(Date.now() - (row.days ?? 0) * DAY);
    fs.utimesSync(path.join(current, "owner.json"), written, written);
    (row.observers ?? []).forEach((observer, index) =>
      record(path.join(current, "observers", `fixture-${index}`), observer),
    );
    assert.equal(lock.reclaim(generation), "retired");
    if (row.note !== undefined) {
      const note = path.join(retired, generation, row.note);
      fs.rmSync(note, { force: true, recursive: true });
      fs.writeFileSync(note, "note\n");
    }
    return generation;
  };

  const rows: Record<string, IRow> = {
    "gone holder": { holder: gone, kept: false },
    "gone holder and gone observer": {
      holder: gone,
      observers: [gone],
      kept: false,
    },
    "live holder": { holder: live, kept: true },
    // Age counts only for a holder that this host cannot ask.
    "remote holder": { holder: remote, days: 29, kept: true },
    "month-old remote holder": { holder: remote, days: 31, kept: false },
    "month-old live holder": { holder: live, days: 31, kept: true },
    "live observer": { holder: gone, observers: [gone, live], kept: true },
    "unreadable observer": { holder: gone, observers: ["{"], kept: true },
    // A machine crash empties records, and ends the processes they name.
    "emptied observers": {
      holder: gone,
      observers: ["", "\0\0"],
      kept: false,
    },
    "emptied holder": { holder: "\0\0", kept: false },
    "emptied holder and live observer": {
      holder: "",
      observers: [live],
      kept: true,
    },
    "malformed holder": { holder: "{", kept: true },
    "holder without a process": { holder: '{"hostname":"x"}', kept: true },
    "holder record of another generation": {
      holder: { ...gone, generation: "0".repeat(32) },
      kept: true,
    },
    "damaged id": { holder: gone, note: "generation", kept: true },
    // Another writer's file says nothing about who can still act.
    "file for all observers": { holder: gone, note: "observers", kept: true },
    "file for one observer": {
      holder: gone,
      note: path.join("observers", "note"),
      kept: true,
    },
  };
  // A successful collection would remove the earlier rows, so none runs yet.
  const generations = new Map(
    Object.entries(rows).map(([name, row]) => [name, retire(row)]),
  );
  // A process killed during its release leaves its signs of life, too.
  const signs = path.join(
    lock.directory,
    `holder-${generations.get("gone holder")}`,
  );
  fs.writeFileSync(signs, "signs\n");

  const outside = path.join(root, "outside");
  TestProject.writeFiles(outside, { keep: "keep\n" });
  const alias = path.join(retired, "a".repeat(32));
  fs.symlinkSync(outside, alias, "junction");
  const leftover = path.join(retired, `${"b".repeat(32)}.collected`);
  record(leftover, "{}");
  const unknown = path.join(retired, "notes");
  fs.mkdirSync(unknown);

  const watched = AuthoredLock.acquire(lock);
  const watcher = path.join(current, "observers", "fixture-live");
  record(watcher, live);
  assert.equal(lock.release(watched), true);

  const failures = new TestFailureLedger();
  const exists = (generation: string): boolean =>
    fs.existsSync(path.join(retired, generation));
  for (const [name, { kept }] of Object.entries(rows))
    failures.row(name, () =>
      assert.equal(exists(generations.get(name)!), kept),
    );
  failures.row("signs of a collected holder", () =>
    assert.equal(fs.existsSync(signs), false),
  );
  failures.row("an alias", () => {
    assert.equal(fs.lstatSync(alias).isSymbolicLink(), true);
    assert.equal(fs.readFileSync(path.join(outside, "keep"), "utf8"), "keep\n");
  });
  failures.row("a leftover of a removal", () =>
    assert.equal(fs.existsSync(leftover), false),
  );
  failures.row("an unknown name", () =>
    assert.equal(fs.existsSync(unknown), true),
  );
  failures.row("a released generation and its last observer", () => {
    assert.equal(exists(watched.generation), true);
    record(path.join(retired, watched.generation, "observers/fixture-live"), {
      ...gone,
    });
    assert.equal(lock.collect(), "kept", "other generations stay");
    assert.equal(exists(watched.generation), false);
  });
  failures.row("a history that does not grow", () => {
    const before = fs.readdirSync(retired).sort();
    for (let run = 0; run < 5; ++run)
      assert.equal(lock.release(AuthoredLock.acquire(lock)), true);
    assert.deepEqual(fs.readdirSync(retired).sort(), before);
    assert.deepEqual(fs.readdirSync(lock.directory).sort(), [
      "protocol-v3",
      "retired",
    ]);
  });
  failures.throwIfFailed("the history has the wrong generations");
}

const DAY = 24 * 60 * 60 * 1000;

interface IRow {
  /** The holder's record, as members or as the text of the file. */
  holder: { hostname: string; pid: number; generation?: string } | string;
  observers?: readonly (object | string)[];
  /** A file of somebody else inside the retired generation. */
  note?: string;
  /** Age of the holder's record. */
  days?: number;
  kept: boolean;
}
