import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { LockHolder } from "../../../../../packages/ttsc/src/internal/LockHolder";
import { LockRecord } from "../../../../../packages/ttsc/src/internal/LockRecord";
import { ProcessIdentity } from "../../../../../packages/ttsc/src/internal/ProcessIdentity";
import { acquirePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/acquirePluginBuildLock";
import { inspectPluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/inspectPluginBuildLock";
import { releasePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/releasePluginBuildLock";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies an inspection of a build lock believes only what the held generation
 * says about itself, and registers its observer once.
 *
 * 1. Give a held generation the record of another one, or a broken record, both
 *    naming an ended process: the lock stays held.
 * 2. Read the size of the running build's output, and none from another
 *    generation's build, a directory, or a link to another place.
 * 3. Look repeatedly: one observer record, no candidate left, and no further
 *    entry made in the lock's directory.
 * 4. Release the lock during a look, once with a successor: the look reports it
 *    released. An id that is unreadable for a moment is read again, and a place
 *    that cannot be asked is not free.
 * 5. Look at a holder of another process table without signs of life: a fresh build
 *    output keeps it, an old one does not.
 * 6. Look twice at a lock of the oldest protocol: both looks return one fence. A
 *    malformed fence refuses, and no candidate is left.
 *
 * @evidence contracts/testing.md#behavioral-verification The shipped inspector runs over real leases and lock directories; its answers and the directories it leaves are compared.
 * @evidence contracts/testing.md#independent-expectations The records, the five written bytes and the malformed fence are authored; a directory's own modification time tells whether an entry was made in it.
 * @evidence contracts/testing.md#distinguishing-cases The record of another generation names a process that ended, which would free the lock if it were believed. Every refused output has the accepted one as its twin.
 * @evidence contracts/testing.md#execution-ownership The case owns its directory, releases its leases and starts nothing.
 */
export function test_inspectpluginbuildlock_ties_every_fact_to_its_generation(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-lock-generation-"),
  );
  const held = (name: string, body: (lock: string) => void): void => {
    const lock = path.join(root, `${name}.lock`);
    const lease = acquirePluginBuildLock(lock);
    assert.ok(lease);
    try {
      body(lock);
    } finally {
      releasePluginBuildLock(lock, lease);
    }
  };
  const current = (lock: string): string => path.join(`${lock}.v3`, "current");
  const active = (lock: string, output = false) => {
    const seen = inspectPluginBuildLock(lock, output);
    assert.equal(seen.state, "active");
    return seen as Extract<typeof seen, { state: "active" }>;
  };
  const rewrite = (lock: string, change: object): void => {
    const file = path.join(current(lock), "owner.json");
    fs.writeFileSync(
      file,
      JSON.stringify({
        ...(JSON.parse(fs.readFileSync(file, "utf8")) as object),
        ...change,
      }),
    );
  };
  const another = { generation: "0".repeat(32), pid: ABSENT_PID };

  // 1. Records that prove nothing about this generation.
  held("another-record", (lock) => {
    rewrite(lock, another);
    assert.match(active(lock).owner, /with unconfirmed generation metadata$/);
  });
  held("broken-record", (lock) => {
    fs.writeFileSync(path.join(current(lock), "owner.json"), "{not json");
    assert.equal(
      active(lock).owner,
      "lock generation with unconfirmed owner.json",
    );
  });

  // 2. The output of the running build.
  const output = (lock: string): string =>
    path.join(current(lock), "go-build-output");
  held("output", (lock) => {
    assert.equal(active(lock, true).outputBytes, undefined);
    fs.mkdirSync(output(lock));
    fs.writeFileSync(path.join(output(lock), "stderr"), "12345");
    assert.equal(active(lock, true).outputBytes, 5);
    assert.equal("outputBytes" in active(lock), false);
    rewrite(lock, another);
    assert.equal(active(lock, true).outputBytes, undefined);
  });
  held("output-directory", (lock) => {
    fs.mkdirSync(path.join(output(lock), "stderr"), { recursive: true });
    assert.equal(active(lock, true).outputBytes, undefined);
  });
  held("output-link", (lock) => {
    const elsewhere = path.join(root, "elsewhere");
    fs.mkdirSync(elsewhere);
    fs.writeFileSync(path.join(elsewhere, "stderr"), "12345");
    fs.symlinkSync(elsewhere, output(lock), "junction");
    assert.equal(active(lock, true).outputBytes, undefined);
  });

  // 3. One registration for every look.
  held("observed", (lock) => {
    active(lock);
    const observers = fs.readdirSync(path.join(current(lock), "observers"));
    assert.equal(observers.length, 1);
    const names = fs.readdirSync(`${lock}.v3`);
    assert.deepEqual(
      names.filter((name) => name.includes("candidate")),
      [],
    );
    const past = new Date(1_600_000_000_000);
    fs.utimesSync(`${lock}.v3`, past, past);
    active(lock);
    active(lock);
    assert.deepEqual(
      fs.readdirSync(path.join(current(lock), "observers")),
      observers,
    );
    assert.equal(
      fs.statSync(`${lock}.v3`).mtimeMs,
      past.getTime(),
      "a registered observer was prepared again",
    );
  });

  // 4. A generation that changes while it is looked at.
  const looking = (
    lock: string,
    look: (directory: string) => string | null,
    identify?: () => object,
  ) => inspectPluginBuildLock(lock, false, 0, look, identify).state;
  held("briefly-unreadable", (lock) => {
    let looks = 0;
    assert.equal(
      looking(lock, (directory) =>
        ++looks < 5 ? null : LockRecord.generation(directory),
      ),
      "active",
    );
  });
  const taken = path.join(root, "taken.lock");
  const first = acquirePluginBuildLock(taken);
  assert.ok(first);
  assert.equal(
    looking(taken, (directory) => {
      const generation = LockRecord.generation(directory);
      releasePluginBuildLock(taken, first);
      return generation;
    }),
    "released",
    "the holder released before the observer was registered",
  );
  const second = acquirePluginBuildLock(taken);
  assert.ok(second);
  let successor: typeof second | null = null;
  assert.equal(
    looking(taken, LockRecord.generation, () => {
      releasePluginBuildLock(taken, second);
      successor = acquirePluginBuildLock(taken);
      fs.mkdirSync(path.join(current(taken), "observers"));
      return ProcessIdentity.of();
    }),
    "released",
    "a successor inherited the look at its predecessor",
  );
  assert.ok(successor);
  assert.equal(releasePluginBuildLock(taken, successor), true);
  // A held place that cannot be asked is not a free one.
  if (process.platform !== "win32") {
    fs.symlinkSync("current", current(taken));
    let looks = 0;
    assert.throws(
      () => looking(taken, () => (++looks === 1 ? null : "0".repeat(32))),
      { code: "ELOOP" },
    );
  }

  // 5. A holder of another process table that shows no signs of life. The
  // output of its build is a trace of it.
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  for (const fresh of [true, false])
    held(`unsigned-${fresh}`, (lock) => {
      const generation = LockRecord.generation(current(lock));
      assert.ok(generation);
      LockHolder.drop(`${lock}.v3`, generation);
      rewrite(lock, { scope: "elsewhere" });
      fs.utimesSync(path.join(current(lock), "owner.json"), old, old);
      fs.mkdirSync(output(lock));
      const stderr = path.join(output(lock), "stderr");
      fs.writeFileSync(stderr, "");
      if (!fresh) fs.utimesSync(stderr, old, old);
      assert.equal(inspectPluginBuildLock(lock, false, 0).state, "active");
      assert.equal(
        inspectPluginBuildLock(lock, false, 1).state,
        fresh ? "active" : "abandoned",
      );
    });

  // 6. The fence of the oldest protocol.
  const oldest = path.join(root, "oldest.lock");
  fs.mkdirSync(oldest);
  const { fence } = active(oldest);
  assert.equal(fence.protocol, "legacy");
  assert.deepEqual(active(oldest).fence, fence);
  const malformed = path.join(root, "malformed.lock");
  fs.mkdirSync(path.join(malformed, "legacy-generation"), { recursive: true });
  fs.writeFileSync(
    path.join(malformed, "legacy-generation", "fence.json"),
    "{}",
  );
  assert.throws(
    () => inspectPluginBuildLock(malformed),
    /invalid legacy plugin build lock fence/,
  );
  assert.deepEqual(
    fs.readdirSync(root).filter((name) => name.includes("candidate")),
    [],
  );
}

/** A pid no system gives to a process. */
const ABSENT_PID = 2_147_483_646;
