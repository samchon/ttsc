import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { Worker } from "node:worker_threads";

import { LockHolder } from "../../../../../packages/ttsc/src/internal/LockHolder";
import { ttsxLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/ttsxLock";
import { buildUnderPluginLock } from "../../../../../packages/ttsc/src/plugin/internal/source/buildUnderPluginLock";
import { pluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/pluginBuildLock";
import { waitForPluginBinary } from "../../../../../packages/ttsc/src/plugin/internal/source/waitForPluginBinary";
import type { DirectoryLock } from "../../../../../packages/ttsc/src/system/lock/DirectoryLock";
import { TestProject } from "../../../../utils/src/TestProject";
import { waitFor } from "../../../../utils/src/internal/waitFor";
import { AuthoredLock } from "../../internal/AuthoredLock";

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
 * 2. Take the binary again as a registered reader: alone, beside a holder, and
 *    refused.
 * 3. Fail a build and require its own error, also when the release fails too.
 * 4. Count the threads that renew a lock: one for each build. Release a lock whose
 *    signs are renewed: its thread ends at once.
 *
 * @evidence contracts/testing.md#behavioral-verification buildUnderPluginLock runs whole with the production acquisition, wait, reclamation and release on real directories; the holder's step runs inside the wait it is given.
 * @evidence contracts/testing.md#independent-expectations The holder and the waiter write different literal bytes, so the binary shows who built it; the reports are literal patterns, and Node itself reports each thread.
 * @evidence contracts/testing.md#distinguishing-cases A release without and with a binary, and a binary published before the wait, during it and after it answered; a holder that lives after its publication against one that ended; an owner that ended before the wait against a released one, the same with a quiet caller, and one another waiter reclaimed first; a registered reader alone against one beside a holder; a failed build with and without a failed release.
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
    const lock = ttsxLock(
      path.join(TestProject.tmpdir("ttsc-renewed-lock-"), "lock"),
    );
    const lease = AuthoredLock.acquire(lock);
    const signs = path.join(lock.directory, `holder-${lease.generation}`);
    fs.utimesSync(signs, new Date(0), new Date(0));
    lease.sustain();
    await waitFor(() => fs.statSync(signs).mtimeMs > 1_000, "a renewal");
    const thread = threads.at(-1)!;
    const exited = new Promise((resolve) => thread.once("exit", resolve));
    // The thread of a lock keeps no process alive, and the case waits for it.
    thread.ref();
    assert.equal(lock.release(lease), true);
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
    generation: string;
    lock: DirectoryLock;
    release: () => void;
  }
  const publish = ({ binary }: IStep): void =>
    fs.writeFileSync(binary, "holder");
  /** Leave the lock as a killed holder does: its record names no process. */
  const end = ({ generation, lock }: IStep): void => {
    LockHolder.drop(lock.directory, generation);
    AuthoredLock.rewriteOwner(lock, { pid: AuthoredLock.ABSENT_PID });
  };
  const report =
    /^ttsc: reclaiming abandoned plugin "unit" cache lock at .*2147483646.* is no longer running\)\n$/;
  for (const [name, row] of Object.entries<{
    /** The holder ended before the build asked for the key. */
    ended?: boolean;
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
    "an ended owner": { ended: true, binary: "waiter", reported: true },
    "an ended owner and a quiet caller": {
      ended: true,
      quiet: true,
      binary: "waiter",
    },
    "an ended owner another waiter reclaimed": {
      ended: true,
      after: ({ lock }) => {
        const seen = lock.inspect();
        assert.ok(seen.state === "abandoned");
        assert.equal(lock.reclaim(seen.generation), "retired");
      },
      binary: "waiter",
    },
  })) {
    const cacheDir = path.join(root, name.replaceAll(" ", "-"));
    const lock = pluginBuildLock(cacheDir);
    const binary = path.join(cacheDir, "plugin");
    fs.mkdirSync(cacheDir);
    const lease = AuthoredLock.acquire(lock);
    const step: IStep = {
      binary,
      generation: lease.generation,
      lock,
      release: () => assert.equal(lock.release(lease), true, name),
    };
    if (row.ended) end(step);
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
        assert.equal(lock.acquire(), "held", name);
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
    assert.deepEqual(lock.inspect(), { state: "released" }, name);
  }

  // 2. The first adoption registers this process as a reader.
  const cacheDir = path.join(root, "registered");
  const lock = pluginBuildLock(cacheDir);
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
  const other = AuthoredLock.acquire(lock);
  assert.deepEqual(adopt(), ["validate", "touch"]);
  assert.equal(lock.release(other), true);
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

  // 3. A failed build, and one whose release fails after it: the place of its
  // generation in the history is taken, so the key stays held.
  for (const stuck of [false, true]) {
    const cacheDir = path.join(root, stuck ? "stuck" : "failing");
    const lock = pluginBuildLock(cacheDir);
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
            if (stuck)
              TestProject.writeFiles(
                path.join(
                  lock.directory,
                  "retired",
                  AuthoredLock.holder(lock)!,
                ),
                { file: "" },
              );
            throw failure;
          },
          wait: () => assert.fail("nobody holds the key"),
          write: (text) => reports.push(text),
        }),
      (error) => error === failure,
    );
    if (!stuck) {
      assert.deepEqual(lock.inspect(), { state: "released" });
      assert.deepEqual([unreleased, reports], [[], []]);
      continue;
    }
    assert.equal(lock.acquire(), "held");
    assert.equal(unreleased.length, 1);
    assert.equal(unreleased[0], failure);
    assert.equal(reports.length, 1);
    assert.match(
      reports[0]!,
      /^ttsc: could not finish cleanup for the plugin "unit" cache lock at .*remains held: /,
    );
  }
  return started;
}
