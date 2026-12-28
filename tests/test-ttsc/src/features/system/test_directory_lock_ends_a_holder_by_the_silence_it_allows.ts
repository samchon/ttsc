import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { LockHolder } from "../../../../../packages/ttsc/src/internal/LockHolder";
import { DirectoryLock } from "../../../../../packages/ttsc/src/system/lock/DirectoryLock";
import type { LockFiles } from "../../../../../packages/ttsc/src/system/lock/LockFiles";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredLock } from "../../internal/AuthoredLock";

/**
 * Verifies that silence ends exactly the holders for which a lock allows it,
 * and only silence that this process watched.
 *
 * A build that must not run twice keeps its lock for as long as its process
 * lives, however quiet it is. Work that may run twice loses it after seconds,
 * so that a stopped bundler does not hold up another one.
 *
 * 1. Look once a second by a clock of the case. A live holder that this process
 *    can ask never ends. One of another process table ends after two minutes,
 *    and so does one whose record names nobody, unless the use keeps it. With
 *    `alsoLocal` a live one ends after the time of the use. A clock that jumps
 *    an hour adds one second.
 * 2. Renew the sign in between: the time starts anew. A renewal that the system
 *    refuses is no error. The release ends the renewal once.
 * 3. Withdraw the promise of signs in another process table. The last trace then
 *    has to be an hour old, and the output of the work is a trace. Refuse the
 *    file of the signs with `alsoLocal`: the time of the use counts from the
 *    last change of the output (samchon/ttsc#3959).
 * 4. Collect a lock whose signs are a day old in one look, but only for a use that
 *    allows it and not an hour before. The former holder then releases without
 *    freeing anything.
 * 5. Abandon a lock: its signs end and it stays.
 *
 * @evidence contracts/testing.md#behavioral-verification The production lock judges real files, whose times the case sets. The clock and the start of the renewal are values that a use may supply.
 * @evidence contracts/testing.md#independent-expectations The first look only starts the watch, so a limit of N seconds needs N + 1 looks one second apart.
 * @evidence contracts/testing.md#distinguishing-cases The same silence meets a holder that can be asked, one that cannot, one without a name and one whose use allows it. A missing, a torn and a foreign record stay under the use that keeps them, and an emptied record and a silent one with a name end there. Each limit is met from both sides.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary folder, never sleeps, and starts no thread and no process.
 */
export function test_directory_lock_ends_a_holder_by_the_silence_it_allows(): void {
  const root = TestProject.tmpdir("ttsc-lock-silence-");
  const failures = new TestFailureLedger();
  let count = 0;
  const row = (name: string, body: (directory: string) => void): void =>
    failures.row(name, () => body(path.join(root, `${count++}.lock`)));
  row("a live holder", (directory) => {
    const { lock, looks } = open(directory);
    const lease = acquire(lock);
    assert.equal(looks(), Infinity);
    assert.equal(lock.release(lease), true);
  });
  row("a holder of another process table", (directory) => {
    const { lock, looks, reason } = open(directory);
    const lease = acquire(lock);
    AuthoredLock.rewriteOwner(lock, {
      hostname: "elsewhere",
      scope: "elsewhere",
    });
    assert.equal(looks(), 121);
    assert.match(
      reason(),
      / belongs to another process table and has shown no sign of life for 120 seconds$/,
    );
    assert.equal(lock.release(lease), true);
  });
  row("a holder without a name", (directory) => {
    const { lock, looks, reason } = open(directory);
    const lease = acquire(lock);
    fs.rmSync(path.join(lease.directory, "owner.json"));
    assert.equal(looks(), 121);
    assert.equal(
      reason(),
      "lock generation with unconfirmed owner.json has shown no sign of life for 120 seconds",
    );
    assert.equal(lock.release(lease), true);
  });
  row("a holder without a name that its use keeps", keepsUnnamed);
  row("a live holder of work that may run twice", mayRunTwice);
  row("a holder without signs", withoutSigns);
  row("a holder without signs of work that may run twice", refusedSigns);
  for (const [hours, forgottenMs, taken] of [
    [23, DAY, false],
    [25, DAY, true],
    [25, undefined, false],
  ] as const)
    row(`a collection after ${hours} hours, limit ${forgottenMs}`, (d) =>
      forgets(d, hours, forgottenMs, taken),
    );
  row("a lock that was abandoned", abandons);
  failures.throwIfFailed("a holder ended too early or too late");
}

const { acquire, holder } = AuthoredLock;

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const MAY_RUN_TWICE = { ms: 15_000, beatMs: 1_000, alsoLocal: true } as const;

/** A lock with a clock and a renewal that only the case moves. */
function open(
  directory: string,
  use: Partial<DirectoryLock.Use> = {},
  changes: Partial<LockFiles> = {},
) {
  let clock = 0;
  let ends = 0;
  const beats: { beat: () => void; milliseconds: number }[] = [];
  const lock = new DirectoryLock(directory, {
    label: "unit lock",
    ...use,
    system: {
      files: AuthoredLock.files(changes),
      now: () => clock,
      repeat: (beat, milliseconds) => {
        beats.push({ beat, milliseconds });
        return () => void ++ends;
      },
    },
  });
  return {
    beats,
    ends: () => ends,
    lock,
    /** Look once a second, and count the looks until the holder is given up. */
    looks: (limit = 300): number => {
      for (let look = 1; look <= limit; ++look) {
        clock += look === 5 ? HOUR : 1_000;
        if (lock.inspect().state !== "active") return look;
      }
      return Infinity;
    },
    reason: (): string => {
      const seen = lock.inspect();
      assert.ok(seen.state === "abandoned", seen.state);
      return seen.reason;
    },
  };
}

/** Date a file back, as if it had last been written then. */
function age(file: string, milliseconds: number): void {
  const written = new Date(Date.now() - milliseconds);
  fs.utimesSync(file, written, written);
}

function signOf(lock: DirectoryLock, lease: DirectoryLock.Lease): string {
  return path.join(lock.directory, `holder-${lease.generation}`);
}

/** Only the record of a crashed machine and a name of its own end this one. */
function keepsUnnamed(directory: string): void {
  const { lock, looks, reason } = open(directory, { keepsUnnamed: true });
  const lease = acquire(lock);
  const record = path.join(lease.directory, "owner.json");
  const named = fs.readFileSync(record, "utf8");
  const owner = "lock generation with unconfirmed owner.json";
  const { generation } = lease;
  for (const text of [
    undefined,
    "{",
    JSON.stringify({ ...JSON.parse(named), generation: "0".repeat(32) }),
  ]) {
    if (text === undefined) fs.rmSync(record);
    else fs.writeFileSync(record, text);
    assert.equal(looks(), Infinity, text);
    assert.deepEqual(lock.inspect(), { state: "active", owner, generation });
  }
  fs.writeFileSync(record, "\0\0");
  assert.equal(reason(), "a machine crash emptied its record");
  fs.writeFileSync(record, named);
  AuthoredLock.rewriteOwner(lock, {
    hostname: "elsewhere",
    scope: "elsewhere",
  });
  assert.equal(looks(), 121);
  assert.equal(lock.release(lease), true);
}

function mayRunTwice(directory: string): void {
  let refused = false;
  const { beats, ends, lock, looks, reason } = open(
    directory,
    { silence: MAY_RUN_TWICE },
    {
      futimesSync: (descriptor, accessed, modified) => {
        if (refused) throw AuthoredLock.refusal("EPERM");
        fs.futimesSync(descriptor, accessed, modified);
      },
    },
  );
  const lease = acquire(lock);
  const sign = signOf(lock, lease);
  age(sign, HOUR);
  assert.equal(looks(10), Infinity);
  const [{ beat, milliseconds }] = beats as [(typeof beats)[number]];
  assert.equal(milliseconds, 1_000);
  beat();
  assert.equal(looks(15), Infinity, "the sign was renewed");
  refused = true;
  beat();
  assert.equal(looks(), 1);
  assert.match(reason(), /^pid \d+ on .* has shown no sign of life for 15 s/);

  assert.equal(ends(), 0);
  assert.equal(lock.release(lease), true);
  assert.deepEqual([beats.length, ends()], [1, 1]);
}

function withoutSigns(directory: string): void {
  const { lock, looks, reason } = open(directory, { traces: ["output"] });
  const lease = acquire(lock);
  AuthoredLock.rewriteOwner(lock, {
    hostname: "elsewhere",
    scope: "elsewhere",
  });
  // No thread could start, so nobody would renew the signs.
  LockHolder.sustain(lock.directory, lease.generation, () => undefined);
  const record = path.join(lease.directory, "owner.json");
  const output = path.join(lease.directory, "output");
  age(record, 2 * HOUR);
  fs.writeFileSync(output, "still at work\n");
  assert.equal(looks(), Infinity);
  age(output, 2 * HOUR);
  // The last answer is reused for as long as a holder would take to renew.
  assert.ok(looks(10) <= 5);
  assert.match(reason(), / left no trace for an hour$/);
  assert.equal(lock.release(lease), true);
}

/** A holder that ended before it wrote its signs looks the same to a waiter. */
function refusedSigns(directory: string): void {
  const { lock, looks, reason } = open(
    directory,
    { silence: MAY_RUN_TWICE, traces: ["output"] },
    {
      openSync: (file, flags, mode) => {
        if (path.basename(String(file)).startsWith("holder-"))
          throw AuthoredLock.refusal("EACCES");
        return fs.openSync(file, flags, mode);
      },
    },
  );
  const lease = acquire(lock);
  assert.equal(fs.existsSync(signOf(lock, lease)), false);
  assert.equal(looks(10), Infinity);
  fs.writeFileSync(path.join(lease.directory, "output"), "at work\n");
  assert.equal(looks(15), Infinity, "the output has grown");
  assert.equal(looks(), 1);
  assert.match(reason(), /^pid \d+ on .* has shown no sign of life for 15 s/);
  assert.equal(lock.release(lease), true);
}

function forgets(
  directory: string,
  hours: number,
  forgottenMs: number | undefined,
  taken: boolean,
): void {
  const { lock } = open(directory, { forgottenMs });
  const lease = acquire(lock);
  const sign = signOf(lock, lease);
  for (const file of [sign, path.join(lease.directory, "owner.json")])
    age(file, hours * HOUR);
  // This process may still come back to a generation it lost.
  assert.equal(lock.collect(), taken ? "kept" : "empty");
  assert.equal(holder(lock), taken ? undefined : lease.generation);
  assert.equal(lease.owns(), !taken);
  assert.equal(fs.existsSync(sign), !taken);
  assert.equal(lock.release(lease), !taken);
  assert.equal(lock.collect(), "empty");
}

function abandons(directory: string): void {
  const { ends, lock } = open(directory);
  const lease = acquire(lock);
  lease.abandon();
  assert.equal(ends(), 1);
  assert.equal(lease.owns(), true);
  assert.equal(fs.existsSync(signOf(lock, lease)), true);
  // The closed file tells it at once where the system frees it with a process.
  assert.equal(
    lock.inspect().state,
    ["darwin", "win32"].includes(process.platform) ? "abandoned" : "active",
  );
  assert.equal(lock.reclaim(lease.generation), "retired");
  assert.equal(ends(), 1);
}
