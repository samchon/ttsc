import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { PluginBuildLockLease } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildLockLease";
import { acquirePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/acquirePluginBuildLock";
import { buildUnderPluginLock } from "../../../../../packages/ttsc/src/plugin/internal/source/buildUnderPluginLock";
import { inspectPluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/inspectPluginBuildLock";
import { reclaimPluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/reclaimPluginBuildLock";
import { releasePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/releasePluginBuildLock";
import { waitForPluginBinary } from "../../../../../packages/ttsc/src/plugin/internal/source/waitForPluginBinary";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a build that found its key locked continues from exactly what the
 * holder left: it builds after a failure, takes a published binary, and
 * reclaims and reports only a holder that ended.
 *
 * 1. Lock the key, start a second build, and let the holder act while that build
 *    waits, before or after the wait reads the lock.
 * 2. Require the number of builds, the binary, the reports and a free key.
 * 3. Fail a build and require its own error and a free key.
 *
 * @evidence contracts/testing.md#behavioral-verification buildUnderPluginLock runs whole with the production acquisition, wait, reclamation and release on real directories; the holder's step runs inside the wait it is given.
 * @evidence contracts/testing.md#independent-expectations The holder and the waiter write different literal bytes, so the binary shows who built it; the reports are literal patterns.
 * @evidence contracts/testing.md#distinguishing-cases A release without and with a binary, and a binary published before the wait, during it and after it answered; an ended owner of the old layout against a released one, the same with a quiet caller, and one another waiter reclaimed first.
 * @evidence contracts/testing.md#execution-ownership One thread plays both builds, so every order is fixed; no process starts and each holder is released by its row.
 */
export function test_a_waiting_build_continues_from_what_its_holder_left(): void {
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
      touch: () => {},
      onReleaseFailure: () => assert.fail(name),
      build: () => {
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
      { waits, builds, adoptions },
      row.binary === "waiter"
        ? { waits: 1, builds: 1, adoptions: 0 }
        : { waits: 1, builds: 0, adoptions: 1 },
      name,
    );
    assert.equal(reports.length, row.reported ? 1 : 0, name);
    if (row.reported) assert.match(reports[0]!, report, name);
    assert.deepEqual(inspectPluginBuildLock(lockDir), { state: "released" });
  }

  const cacheDir = path.join(root, "failing");
  fs.mkdirSync(cacheDir);
  const failure = new Error("authored build failure");
  assert.throws(
    () =>
      buildUnderPluginLock({
        cacheDir,
        binaryPath: path.join(cacheDir, "plugin"),
        lockInfo: { label: "plugin", pluginName: "unit", quiet: false },
        validateAdoption: () => assert.fail("nothing was published"),
        touch: () => {},
        onReleaseFailure: () => assert.fail("the lock is free"),
        build: () => {
          throw failure;
        },
        wait: () => assert.fail("nobody holds the key"),
        write: (text) => assert.fail(text),
      }),
    (error) => error === failure,
  );
  assert.deepEqual(inspectPluginBuildLock(`${cacheDir}.lock`), {
    state: "released",
  });
}
