import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Worker } from "node:worker_threads";

import { LockHolder } from "../../../../../packages/ttsc/src/internal/LockHolder";
import { SourceNativeRetirement } from "../../../../../packages/ttsc/src/internal/SourceNativeRetirement";
import { acquireDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/acquireDependencyBuildLock";
import { releaseDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/releaseDependencyBuildLock";
import type { PluginBuildLockLease } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildLockLease";
import { acquirePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/acquirePluginBuildLock";
import { buildUnderPluginLock } from "../../../../../packages/ttsc/src/plugin/internal/source/buildUnderPluginLock";
import { inspectPluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/inspectPluginBuildLock";
import { reclaimPluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/reclaimPluginBuildLock";
import { releasePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/releasePluginBuildLock";
import { waitForPluginBinary } from "../../../../../packages/ttsc/src/plugin/internal/source/waitForPluginBinary";
import { TestProject } from "../../../../utils/src/TestProject";
import { waitFor } from "../../../../utils/src/internal/waitFor";

/**
 * Verifies a build that found its key locked continues from exactly what the
 * holder left: it builds after a failure, takes a published binary, and
 * reclaims and reports only a holder that ended.
 *
 * A binary handed out without a reader's record may be deleted while it runs,
 * and a long build without signs of life loses its lock to another container. A
 * failed `ttsx` kills its prebuild workers. One killed while it registered as a
 * reader of a published binary kept the next `ttsx` waiting for ten minutes.
 *
 * 1. Lock the key, start a second build, and let the holder act while that build
 *    waits, before or after the wait reads the lock. Require the number of
 *    builds, the binary, its one reader, the reports and a free key.
 * 2. Take the binary again as a registered reader: beside a holder, refused, and
 *    while a command still guards the key.
 * 3. Fail a build and require its own error, also when the release fails too.
 * 4. Count the threads that renew a lock: one for each build. Release a lock whose
 *    signs are renewed: its thread ends at once.
 *
 * @evidence contracts/testing.md#behavioral-verification buildUnderPluginLock runs whole with the production acquisition, wait, reclamation and release on real directories; the holder's step runs inside the wait it is given.
 * @evidence contracts/testing.md#independent-expectations The holder and the waiter write different literal bytes, so the binary shows who built it; the reports are literal patterns, and Node itself reports each thread.
 * @evidence contracts/testing.md#distinguishing-cases A release without and with a binary, and a binary published before the wait, during it and after it answered; a holder that lives after its publication against one that ended; an ended owner of the old layout against a released one, the same with a quiet caller, and one another waiter reclaimed first; a registered reader beside a holder against one beside a guard; a failed build with and without a failed release.
 * @evidence contracts/testing.md#execution-ownership One thread plays both builds, so every order is fixed; no process starts and each holder is released by its row.
 */
export async function test_a_waiting_build_continues_from_what_its_holder_left(): Promise<void> {
  // Node reports a thread one turn after its start, so an earlier case's first.
  const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
  await turn();
  const threads: Worker[] = [];
  const record = (thread: Worker) => void threads.push(thread);
  process.on("worker", record);
  try {
    const builds = playBuilds();
    await turn();
    assert.equal(
      threads.length,
      builds,
      "a build, and nothing else, renews its lock",
    );

    // 4. The unit guard lets no time pass between two renewals of the thread.
    const lock = path.join(TestProject.tmpdir("ttsc-renewed-lock-"), "lock");
    const lease = acquireDependencyBuildLock(lock);
    assert.ok(lease);
    const signs = path.join(lock, `holder-${lease.generation}`);
    fs.utimesSync(signs, new Date(0), new Date(0));
    LockHolder.sustain(lock, lease.generation);
    await waitFor(() => fs.statSync(signs).mtimeMs > 1_000, "a renewal");
    const thread = threads.at(-1)!;
    const exited = new Promise((resolve) => thread.once("exit", resolve));
    // The thread of a lock keeps no process alive, and the case waits for it.
    thread.ref();
    assert.equal(releaseDependencyBuildLock(lock, lease), true);
    // Nothing but the release wakes the thread, so the case hangs without it.
    await exited;
  } finally {
    process.off("worker", record);
  }
}

/** Play every build of the case and return how many there were. */
function playBuilds(): number {
  let started = 0;
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-waiting-build-"),
  );
  interface IStep {
    binary: string;
    lockDir: string;
    release: () => void;
  }
  const publish = ({ binary }: IStep): void =>
    fs.writeFileSync(binary, "holder");
  /** Leave the lock as a killed holder does: its record names no process. */
  const end = ({ lockDir }: IStep): void => {
    const record = path.join(`${lockDir}.v3`, "current", "owner.json");
    const owner = JSON.parse(fs.readFileSync(record, "utf8"));
    LockHolder.drop(`${lockDir}.v3`, owner.generation);
    fs.writeFileSync(record, JSON.stringify({ ...owner, pid: 2_147_483_646 }));
  };
  const report =
    /^ttsc: reclaiming abandoned plugin "unit" cache lock at .*2147483646.* is no longer running\)\n$/;
  for (const [name, row] of Object.entries<{
    /** The holder's lock is of the old layout and its owner ended. */
    legacy?: boolean;
    quiet?: boolean;
    /** What the holder does before the wait reads the lock. */
    before?: (step: IStep) => void;
    /** What it does between the wait's answer and the next acquisition. */
    after?: (step: IStep) => void;
    binary: "holder" | "waiter";
    reported?: true;
  }>({
    "a failed holder": { before: (s) => s.release(), binary: "waiter" },
    "a holder that published": {
      before: (s) => {
        publish(s);
        s.release();
      },
      binary: "holder",
    },
    "a holder that published and still releases": {
      before: publish,
      after: (s) => s.release(),
      binary: "holder",
    },
    "a holder that published and ended": {
      before: (s) => {
        publish(s);
        end(s);
      },
      binary: "holder",
      reported: true,
    },
    "another build after the release": {
      before: (s) => s.release(),
      after: publish,
      binary: "holder",
    },
    "an ended owner of the old layout": {
      legacy: true,
      binary: "waiter",
      reported: true,
    },
    "an ended owner and a quiet caller": {
      legacy: true,
      quiet: true,
      binary: "waiter",
    },
    "an ended owner another waiter reclaimed": {
      legacy: true,
      after: ({ lockDir }) => {
        const seen = inspectPluginBuildLock(lockDir);
        assert.ok(seen.state === "abandoned");
        assert.equal(reclaimPluginBuildLock(lockDir, seen.fence), true);
      },
      binary: "waiter",
    },
  })) {
    const cacheDir = path.join(root, name.replaceAll(" ", "-"));
    const lockDir = `${cacheDir}.lock`;
    const binary = path.join(cacheDir, "plugin");
    fs.mkdirSync(cacheDir);
    let lease: PluginBuildLockLease | null = null;
    if (row.legacy) {
      fs.mkdirSync(lockDir);
      fs.writeFileSync(
        path.join(lockDir, "owner.json"),
        JSON.stringify({
          hostname: os.hostname(),
          pid: 2_147_483_646,
          startedAt: new Date().toISOString(),
        }),
      );
    } else {
      lease = acquirePluginBuildLock(lockDir);
      assert.ok(lease, name);
    }
    const step: IStep = {
      binary,
      lockDir,
      release: () =>
        assert.equal(releasePluginBuildLock(lockDir, lease!), true, name),
    };
    let waits = 0;
    let builds = 0;
    let adoptions = 0;
    let touches = 0;
    const reports: string[] = [];
    const built = buildUnderPluginLock({
      cacheDir,
      binaryPath: binary,
      lockInfo: {
        label: "plugin",
        pluginName: "unit",
        quiet: row.quiet === true,
      },
      validateAdoption: () => ++adoptions,
      touch: () => ++touches,
      onReleaseFailure: () => assert.fail(name),
      build: () => {
        ++started;
        ++builds;
        assert.equal(acquirePluginBuildLock(lockDir), null, name);
        fs.writeFileSync(binary, "waiter");
        return binary;
      },
      wait: (props) => {
        // A second wait would mean that the first answer led nowhere.
        assert.equal(++waits, 1, name);
        row.before?.(step);
        const answer = waitForPluginBinary(props);
        row.after?.(step);
        return answer;
      },
      write: (text) => reports.push(text),
    });
    assert.equal(built, binary, name);
    assert.equal(fs.readFileSync(binary, "utf8"), row.binary, name);
    assert.deepEqual(
      { waits, builds, adoptions, touches },
      row.binary === "waiter"
        ? { waits: 1, builds: 1, adoptions: 0, touches: 0 }
        : { waits: 1, builds: 0, adoptions: 1, touches: 1 },
      name,
    );
    assert.equal(
      fs.readdirSync(path.join(cacheDir, ".binary-users")).length,
      1,
      name,
    );
    assert.equal(reports.length, row.reported ? 1 : 0, name);
    if (row.reported) assert.match(reports[0]!, report, name);
    assert.deepEqual(inspectPluginBuildLock(lockDir), { state: "released" });
  }

  // 2. The first adoption registers this process as a reader.
  const cacheDir = path.join(root, "registered");
  const lockDir = `${cacheDir}.lock`;
  const binary = path.join(cacheDir, "plugin");
  fs.mkdirSync(cacheDir);
  fs.writeFileSync(binary, "published");
  const adopt = (
    change: Partial<Parameters<typeof buildUnderPluginLock>[0]> = {},
  ): string[] => {
    const events: string[] = [];
    assert.equal(
      buildUnderPluginLock({
        cacheDir,
        binaryPath: binary,
        lockInfo: { label: "plugin", pluginName: "unit", quiet: false },
        validateAdoption: () => events.push("validate"),
        touch: () => events.push("touch"),
        onReleaseFailure: () => assert.fail("the lock is free"),
        build: () => assert.fail("the binary is published"),
        wait: () => assert.fail("a reader needs no lock"),
        write: (text) => assert.fail(text),
        ...change,
      }),
      binary,
    );
    return events;
  };
  assert.deepEqual(adopt(), ["validate", "touch"]);
  const other = acquirePluginBuildLock(lockDir);
  assert.ok(other);
  assert.deepEqual(adopt(), ["validate", "touch"]);
  assert.equal(releasePluginBuildLock(lockDir, other), true);
  const refusal = new Error("authored refusal");
  assert.throws(
    () =>
      adopt({
        validateAdoption: () => {
          throw refusal;
        },
        touch: () => assert.fail("a refused binary is not used"),
      }),
    (error) => error === refusal,
  );
  // A command of the previous holder may still read what lies beside it.
  SourceNativeRetirement.run(SourceNativeRetirement.createScope("unit"), () => {
    SourceNativeRetirement.register({
      fenceRoot: `${lockDir}.v3`,
      retainedPaths: [cacheDir],
    });
    SourceNativeRetirement.begin("compile");
    let waits = 0;
    const events = adopt({
      wait: () => {
        assert.equal(++waits, 1);
        SourceNativeRetirement.settle("compile", "joined");
        return { outcome: "released" };
      },
    });
    assert.deepEqual([waits, ...events], [1, "validate", "touch"]);
  });

  // 3. A failed build, and one whose lock cannot be released after it.
  for (const stuck of [false, true]) {
    const cacheDir = path.join(root, stuck ? "stuck" : "failing");
    const protocolDir = `${cacheDir}.lock.v3`;
    const guards = path.join(protocolDir, ".ttsc-native-retirements");
    fs.mkdirSync(cacheDir);
    const failure = new Error("authored build failure");
    const unreleased: unknown[] = [];
    const reports: string[] = [];
    assert.throws(
      () =>
        buildUnderPluginLock({
          cacheDir,
          binaryPath: path.join(cacheDir, "plugin"),
          lockInfo: { label: "plugin", pluginName: "unit", quiet: false },
          validateAdoption: () => assert.fail("nothing was published"),
          touch: () => assert.fail("nothing was published"),
          onReleaseFailure: (error) => unreleased.push(error),
          build: () => {
            ++started;
            if (stuck) TestProject.writeFiles(guards, { "unknown.json": "{}" });
            throw failure;
          },
          wait: () => assert.fail("nobody holds the key"),
          write: (text) => reports.push(text),
        }),
      (error) => error === failure,
    );
    if (!stuck) {
      assert.deepEqual([unreleased, reports], [[], []]);
      assert.deepEqual(inspectPluginBuildLock(`${cacheDir}.lock`), {
        state: "released",
      });
      continue;
    }
    assert.equal(unreleased.length, 1);
    assert.equal(unreleased[0], failure);
    assert.equal(reports.length, 1);
    assert.match(
      reports[0]!,
      /^ttsc: could not finish cleanup for the plugin "unit" cache lock at .*unknown\.json/,
    );
    const holder = fs
      .readdirSync(protocolDir)
      .find((name) => name.startsWith("holder-"))!;
    LockHolder.drop(protocolDir, holder.slice("holder-".length));
  }
  return started;
}
