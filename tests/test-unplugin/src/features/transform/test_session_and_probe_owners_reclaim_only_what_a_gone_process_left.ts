import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TTSC_TRANSFORM_SESSION_ENV } from "../../../../../packages/unplugin/src/core/transform/session/TTSC_TRANSFORM_SESSION_ENV";
import { openTtscTransformSession } from "../../../../../packages/unplugin/src/core/transform/session/openTtscTransformSession";
import { sweepAbandonedWatchProbes } from "../../../../../packages/unplugin/src/core/transform/tracker/broker/sweepAbandonedWatchProbes";
import { ProcessOwner } from "../../../../../packages/unplugin/src/core/transform/utils/ProcessOwner";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the session store and the watch probes: which directories of the
 * shared parent they remove, and what a pooled worker inherits.
 *
 * Both parents hold directories of many processes and of other tools. Removing
 * one too many takes a live dev server's storage, and removing none lets every
 * crash leave a directory for good (samchon/ttsc#1483).
 *
 * 1. Open a session beside directories of gone and live owners and foreign names;
 *    compare what remains, the environment and the opened pool.
 * 2. Open it again, with a store that is unusable in each way, and beside a
 *    leftover whose removal is refused once.
 * 3. Sweep watch probes beside the same kinds of names.
 *
 * @evidence contracts/testing.md#behavioral-verification Both owners run over real directories; which process ended is supplied.
 * @evidence contracts/testing.md#independent-expectations The remaining names are written by hand from the documented naming rules. The inherited variable is the public name the workers read.
 * @evidence contracts/testing.md#distinguishing-cases Gone, live and this process's own ids, a missing or malformed id, a foreign prefix and the store itself. An inherited live store contrasts with a relative path, a missing directory and a file. A refused user directory, a refused store and a failing pool each leave the session closed, while a refused removal leaves it open.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over private directories and a supplied environment. No process runs.
 */
export function test_session_and_probe_owners_reclaim_only_what_a_gone_process_left(): void {
  const parent = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-unplugin-owners-"),
  );
  const make = (root: string, names: string[]): void => {
    for (const name of names) {
      fs.mkdirSync(path.join(root, name), { recursive: true });
      fs.writeFileSync(path.join(root, name, "kept"), "");
    }
  };
  /** The names below `root`, after a sweep that finds only 41 gone. */
  const names = (root: string) => fs.readdirSync(root).sort();
  const gone = (owner: string, directory: string): boolean => {
    assert.ok(fs.statSync(directory).isDirectory(), "its age can be read");
    return owner === "41" || owner === "41-0123abcd-8812";
  };

  // 1. A new session.
  const user = path.join(parent, "user");
  make(user, ["41-clock", "41-AbC123", "42-clock", "42-AbC123"]);
  make(user, ["41-0123abcd-8812-clock", "42-0123abcd-8812-clock"]);
  const foreign = ["41-other", "41", "041-clock", "x41-clock", "notes"];
  make(user, foreign);
  const pools: string[] = [];
  /** The leftover another program holds, so that its removal is refused. */
  let held: string | undefined;
  const environment: NodeJS.ProcessEnv = {};
  const host = {
    environment,
    openTransformPool: (directory: string) => void pools.push(directory),
    ownerGone: gone,
    remove: (directory: string): void => {
      if (path.basename(directory) === held) throw new Error("EBUSY");
      fs.rmSync(directory, { recursive: true });
    },
    stateDirectory: (segment?: string): string | undefined => {
      const directory = path.join(user, segment ?? "");
      fs.mkdirSync(directory, { recursive: true });
      return directory;
    },
  };
  const store = openTtscTransformSession(host);
  assert.equal(store, path.join(user, "shared"));
  assert.deepEqual(
    names(user),
    [
      "42-0123abcd-8812-clock",
      "42-AbC123",
      "42-clock",
      ...foreign,
      "shared",
    ].sort(),
  );
  assert.deepEqual(environment, { [TTSC_TRANSFORM_SESSION_ENV]: store });
  assert.deepEqual(pools, [user]);

  // 2. A live store is kept as it is, and an unusable one is opened anew.
  assert.equal(
    openTtscTransformSession({
      ...host,
      stateDirectory: () => assert.fail("an inherited store is kept"),
    }),
    store,
  );
  assert.equal(pools.length, 1);
  const file = path.join(parent, "file");
  fs.writeFileSync(file, "");
  for (const unusable of ["relative", path.join(parent, "missing"), file]) {
    environment[TTSC_TRANSFORM_SESSION_ENV] = unusable;
    assert.equal(openTtscTransformSession(host), store, unusable);
    assert.equal(environment[TTSC_TRANSFORM_SESSION_ENV], store, unusable);
  }
  for (const [name, change] of [
    ["no user directory", { stateDirectory: () => undefined }],
    [
      "no store",
      { stateDirectory: (segment?: string) => (segment ? undefined : user) },
    ],
    [
      "an unreadable user directory",
      { stateDirectory: () => path.join(parent, "missing") },
    ],
    [
      "a pool that cannot open",
      {
        openTransformPool: () => {
          throw new Error("EACCES");
        },
      },
    ],
  ] as const) {
    const closed: NodeJS.ProcessEnv = {};
    assert.equal(
      openTtscTransformSession({ ...host, environment: closed, ...change }),
      undefined,
      name,
    );
    assert.deepEqual(closed, {}, `${name}: the workers inherit nothing`);
  }

  // A leftover that cannot be removed closes no session: the ones on both sides
  // of it go, and a later session collects it.
  const kept = names(user);
  make(user, ["41-aaaaaa", "41-bbbbbb", "41-cccccc"]);
  held = "41-bbbbbb";
  const opened: NodeJS.ProcessEnv = {};
  assert.equal(
    openTtscTransformSession({ ...host, environment: opened }),
    store,
  );
  assert.deepEqual(opened, { [TTSC_TRANSFORM_SESSION_ENV]: store });
  assert.deepEqual(names(user), [...kept, held].sort());
  held = undefined;
  assert.equal(openTtscTransformSession({ ...host, environment: {} }), store);
  assert.deepEqual(names(user), kept);

  // 3. Watch probes and clock probes, by their own prefixes.
  const cache = path.join(parent, "cache");
  const own = `probe-${ProcessOwner.name()}`;
  make(cache, ["probe-41", "probe-42", "probe-041", "probe-41x", "clock-41"]);
  make(cache, ["probe-41-0123abcd-8812", own, "probe-"]);
  sweepAbandonedWatchProbes(cache, "probe-", (owner, directory) => {
    assert.notEqual(owner, ProcessOwner.name(), "it never asks about itself");
    return gone(owner, directory);
  });
  assert.deepEqual(
    names(cache),
    ["probe-42", "probe-041", "probe-41x", "clock-41", own, "probe-"].sort(),
  );

  // A live owner of another process table keeps what it used within a day.
  const elsewhere = ProcessOwner.format({
    hostname: "elsewhere",
    pid: 0x7fffffff,
    scope: "another table",
  });
  make(cache, [`probe-${elsewhere}`]);
  sweepAbandonedWatchProbes(cache, "probe-");
  assert.ok(names(cache).includes(`probe-${elsewhere}`));
  sweepAbandonedWatchProbes(path.join(parent, "missing"), "probe-", gone);
}
