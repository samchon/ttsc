import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { userStateDirectory } from "../../../../../packages/unplugin/src/core/transform/filesystem/userStateDirectory";
import { TTSC_TRANSFORM_SESSION_ENV } from "../../../../../packages/unplugin/src/core/transform/session/TTSC_TRANSFORM_SESSION_ENV";
import { openTtscTransformSession } from "../../../../../packages/unplugin/src/core/transform/session/openTtscTransformSession";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the session store: which directories of the shared parent it
 * removes, and what a pooled worker inherits.
 *
 * The parent holds directories of many processes and of other tools. Removing
 * one too many takes a live dev server's storage, and removing none lets every
 * crash leave a directory for good (samchon/ttsc#1483).
 *
 * 1. Open a session beside directories of gone and live owners and foreign names;
 *    compare what remains, the environment, the opened pool and the requests
 *    for the state directory.
 * 2. Open it again, with a store that is unusable in each way, with the real
 *    provider below a user directory it must refuse, and beside a leftover
 *    whose removal is refused once.
 *
 * @evidence contracts/testing.md#behavioral-verification The session opens over real directories; which process ended is supplied.
 * @evidence contracts/testing.md#independent-expectations The remaining names are written by hand from the documented naming rules. The inherited variable is the public name the workers read.
 * @evidence contracts/testing.md#distinguishing-cases Gone and live ids, a missing or malformed id, a foreign name and the store itself. An inherited live store contrasts with a relative path, a missing directory and a file. A refused store, a user directory that is a link, a file or open to others, and a failing pool each leave the session closed, while a refused removal leaves it open.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over private directories and a supplied environment. No process runs.
 */
export function test_session_and_probe_owners_reclaim_only_what_a_gone_process_left(): void {
  const rows = new TestFailureLedger();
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
  /** What was asked of the state directory. */
  const requests: (string | undefined)[] = [];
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
      requests.push(segment);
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
  // Each request selects the temporary directory again (samchon/ttsc#2899).
  assert.deepEqual(requests, ["shared"]);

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
    rows.row(unusable, () => {
      environment[TTSC_TRANSFORM_SESSION_ENV] = unusable;
      assert.equal(openTtscTransformSession(host), store);
      assert.equal(environment[TTSC_TRANSFORM_SESSION_ENV], store);
    });
  }
  for (const [name, change] of [
    ["no store", { stateDirectory: () => undefined }],
    [
      "an unreadable user directory",
      { stateDirectory: () => path.join(parent, "missing", "shared") },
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
    rows.row(name, () => {
      const closed: NodeJS.ProcessEnv = {};
      assert.equal(
        openTtscTransformSession({ ...host, environment: closed, ...change }),
        undefined,
      );
      assert.deepEqual(closed, {}, "the workers inherit nothing");
    });
  }

  // The real provider refuses a store below a user directory that is a link, a
  // file or, where modes exist, open to others. Nothing is written behind it.
  const real = path.dirname(userStateDirectory("shared")!);
  const aside = `${real}-aside`;
  const target = path.join(parent, "target");
  fs.mkdirSync(target);
  fs.renameSync(real, aside);
  try {
    for (const [name, place] of [
      ["a link", () => fs.symlinkSync(target, real, "junction")],
      ["a file", () => fs.writeFileSync(real, "")],
      ...(process.getuid === undefined
        ? []
        : [
            [
              "a directory open to others",
              () => {
                fs.mkdirSync(real);
                fs.chmodSync(real, 0o755);
              },
            ] as const,
          ]),
    ] as const) {
      rows.row(name, () => {
        place();
        const closed: NodeJS.ProcessEnv = {};
        const opened: string[] = [];
        assert.equal(
          openTtscTransformSession({
            environment: closed,
            openTransformPool: (directory) => void opened.push(directory),
            ownerGone: gone,
            remove: host.remove,
            stateDirectory: userStateDirectory,
          }),
          undefined,
        );
        assert.deepEqual(closed, {});
        assert.deepEqual(opened, []);
        assert.deepEqual(names(target), []);
      });
      fs.rmSync(real, { force: true, recursive: true });
    }
  } finally {
    fs.rmSync(real, { force: true, recursive: true });
    fs.renameSync(aside, real);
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
  rows.throwIfFailed("a session left its store in a wrong state");
}
