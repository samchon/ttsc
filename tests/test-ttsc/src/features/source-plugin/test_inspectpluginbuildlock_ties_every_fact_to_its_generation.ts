import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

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
 * 4. Look twice at a lock of the oldest protocol: both looks return one fence. A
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

  // 4. The fence of the oldest protocol.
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
