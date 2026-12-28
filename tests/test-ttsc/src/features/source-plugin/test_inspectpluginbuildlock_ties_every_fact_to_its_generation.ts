import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { LockHolder } from "../../../../../packages/ttsc/src/internal/LockHolder";
import { LockRecord } from "../../../../../packages/ttsc/src/internal/LockRecord";
import { acquirePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/acquirePluginBuildLock";
import { inspectPluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/inspectPluginBuildLock";
import { reclaimPluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/reclaimPluginBuildLock";
import { releasePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/releasePluginBuildLock";
import { waitForPluginBinary } from "../../../../../packages/ttsc/src/plugin/internal/source/waitForPluginBinary";
import { ProcessIdentity } from "../../../../../packages/ttsc/src/system/process/ProcessIdentity";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies an inspection of a build lock believes only what the held generation
 * says about itself, and registers its observer once.
 *
 * 1. Give a held generation the record of another one, or a broken record, both
 *    naming an ended process: the lock stays held. Read the size of the running
 *    build's output, and none from another generation's build, a directory, or
 *    a link to another place.
 * 2. Look repeatedly: one observer record, no candidate left, and no further entry
 *    made in the lock's directory.
 * 3. Release the lock during a look, once with a successor: the look reports it
 *    released. An id that is unreadable for a moment is read again, and a place
 *    that cannot be asked is not free.
 * 4. Right after the generation was confirmed, let the holder release the lock and
 *    end, or close its file and not remove it yet: the lock is released. The
 *    same end without a release leaves it abandoned.
 * 5. Look at a holder of another process table without signs of life: a fresh
 *    build output keeps it, an old one does not. Look twice at a lock of the
 *    oldest protocol: both looks return one fence. A malformed fence refuses,
 *    and no candidate is left.
 * 6. Look at an old lock that lets nobody record a fence, and at a file in its
 *    place: one look ends with a held lock whose fence retires nothing, and a
 *    wait for it ends with its budget (samchon/ttsc#3805).
 *
 * @evidence contracts/testing.md#behavioral-verification The shipped inspector runs over real leases and lock directories; its answers and the directories it leaves are compared.
 * @evidence contracts/testing.md#independent-expectations The records, the five written bytes and the malformed fence are authored; a directory's own modification time tells whether an entry was made in it.
 * @evidence contracts/testing.md#distinguishing-cases The record of another generation names a process that ended, which would free the lock if it were believed. Every refused output has the accepted one as its twin, and every release before the verdict has the same end without one. A lock that refuses its fence stays held, while a path that cannot be asked and a cache that refuses the candidate are errors.
 * @evidence contracts/testing.md#execution-ownership The case owns its directory, releases its leases and starts nothing.
 */
export function test_inspectpluginbuildlock_ties_every_fact_to_its_generation(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-lock-generation-"),
  );
  const held = (
    name: string,
    body: (
      lock: string,
      lease: NonNullable<ReturnType<typeof acquirePluginBuildLock>>,
    ) => void,
  ): void => {
    const lock = path.join(root, `${name}.lock`);
    const lease = acquirePluginBuildLock(lock);
    assert.ok(lease);
    try {
      body(lock, lease);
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
  for (const [name, record] of [
    ["broken-record", "{not json"],
    ["nameless-record", "{}"],
  ] as const)
    held(name, (lock) => {
      fs.writeFileSync(path.join(current(lock), "owner.json"), record);
      assert.equal(
        active(lock).owner,
        "lock generation with unconfirmed owner.json",
      );
    });

  // The output of the running build.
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

  // 2. One registration for every look.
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

  held("unidentified", (lock) => {
    const unknown = new Error("identity unavailable");
    assert.throws(
      () =>
        inspectPluginBuildLock(lock, false, 0, undefined, () => {
          throw unknown;
        }),
      unknown,
    );
    assert.deepEqual(
      fs.readdirSync(`${lock}.v3`).filter((name) => name.includes("candidate")),
      [],
    );
  });

  // 3. A generation that changes while it is looked at.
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

  // 4. The second look confirms the generation, and the holder is judged after
  // it. Where the system frees a holder's file with its process, a free file
  // tells of an end as an absent process does.
  for (const [end, change] of [
    ["ended", { pid: ABSENT_PID }],
    ...(LockHolder.RECORD.held === true ? [["closed", {}] as const] : []),
  ] as const)
    for (const releases of [true, false])
      held(`${end}-${releases}`, (lock, lease) => {
        rewrite(lock, change);
        let looks = 0;
        const state = looking(lock, (directory) => {
          const generation = LockRecord.generation(directory);
          if (++looks !== 2) return generation;
          if (releases) assert.equal(releasePluginBuildLock(lock, lease), true);
          else LockHolder.drop(`${lock}.v3`, lease.generation);
          if (end === "closed")
            fs.writeFileSync(
              path.join(`${lock}.v3`, `holder-${lease.generation}`),
              "signs\n",
            );
          return generation;
        });
        assert.equal(state, releases ? "released" : "abandoned", end);
      });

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

  // A folder in the place of the id tells no generation.
  const unnamed = path.join(root, "unnamed");
  fs.mkdirSync(path.join(unnamed, "generation"), { recursive: true });
  assert.equal(LockRecord.generation(unnamed), null);

  // The fence of the oldest protocol.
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

  // 6. An old lock that lets nobody record a fence.
  const unfenced = path.join(root, "unfenced.lock");
  fs.writeFileSync(unfenced, "");
  const refusing = [unfenced];
  const guarded = process.platform !== "win32" && process.getuid?.() !== 0;
  if (guarded) {
    const closed = path.join(root, "closed.lock");
    fs.mkdirSync(closed, { mode: 0o555 });
    refusing.push(closed);
  }
  for (const lock of refusing) {
    const seen = active(lock);
    assert.deepEqual(seen, {
      state: "active",
      owner: "legacy lock without a confirmed fence",
      fence: { protocol: "legacy", generation: "" },
    });
    assert.equal(reclaimPluginBuildLock(lock, seen.fence), false);
    let clock = 0;
    assert.throws(
      () =>
        waitForPluginBinary(
          {
            binaryPath: path.join(root, "absent", "plugin"),
            lockDir: lock,
            lockInfo: { label: "plugin", pluginName: "old", quiet: true },
            timeoutMs: 300,
          },
          { now: () => clock, sleep: (ms) => void (clock += ms) },
        ),
      /timed out after .* legacy lock without a confirmed fence may still be/,
    );
    assert.equal(fs.existsSync(lock), true);
  }
  if (guarded) {
    const cache = path.join(root, "cache");
    fs.mkdirSync(path.join(cache, "old.lock"), { recursive: true });
    fs.chmodSync(cache, 0o555);
    try {
      assert.throws(
        () => inspectPluginBuildLock(path.join(cache, "old.lock")),
        {
          code: "EACCES",
        },
      );
    } finally {
      fs.chmodSync(cache, 0o755);
    }
  }
  // Windows needs a privilege to create such a link.
  if (process.platform !== "win32") {
    const endless = path.join(root, "endless.lock");
    fs.symlinkSync("endless.lock", endless);
    assert.throws(() => inspectPluginBuildLock(endless), { code: "ELOOP" });
  }
  assert.deepEqual(
    fs.readdirSync(root).filter((name) => name.includes("candidate")),
    [],
  );
}

/** A pid no system gives to a process. */
const ABSENT_PID = 2_147_483_646;
