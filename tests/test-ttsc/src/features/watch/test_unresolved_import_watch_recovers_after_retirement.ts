import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { UnresolvedImportWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/UnresolvedImportWatch";
import { TestProject } from "../../../../utils/src/TestProject";
import { authorDirectoryWatches } from "../../internal/authorDirectoryWatches";

/**
 * Verifies a failed retirement cannot strand another lookup or the next
 * compiler question (#3481).
 *
 * 1. Wait for a file in each of two directories and replace both directories.
 * 2. Make the first close fail during the next answer. Require both replacement
 *    watches, the original error and no pending question.
 * 3. Fail an observation during registration, then repeat the same report. Deliver
 *    a file creation through the replacement and require one build, even when
 *    closing its obsolete watch fails too.
 *
 * @evidence contracts/testing.md#behavioral-verification The production owner follows compiler answers over real directories through recorded subscriptions.
 * @evidence contracts/testing.md#independent-expectations Renaming both parents changes their identities. Only the two replacements can report the new file.
 * @evidence contracts/testing.md#distinguishing-cases Failure during retirement must allow renewal. Failure while applying an answer must permit a fresh question about the same imports.
 * @evidence contracts/testing.md#execution-ownership In-process promises and authored notifications exercise the unit without a compiler process or native watcher.
 */
export async function test_unresolved_import_watch_recovers_after_retirement(): Promise<void> {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-retire-"));
  const directories = ["first", "second"].map((name) => path.join(root, name));
  for (const directory of directories) fs.mkdirSync(directory);
  const files = directories.map((dir) => path.join(dir, "next.ts"));
  const backend = authorDirectoryWatches();
  const active = () => backend.watches.filter(({ active }) => active);
  const retirement = new Error("cannot close the first watch");
  const obsolete = new Error("cannot close the obsolete watch");
  const reading = new Error("cannot read the coverage");
  const errors: unknown[] = [];
  const builds: (string | undefined)[] = [];
  let closes = 0;
  let questions = 0;
  let refuse = false;
  const watch = new UnresolvedImportWatch({
    hears: () => {
      if (refuse) throw reading;
      return () => false;
    },
    holds: () => false,
    inspect: () => ({ directories: [], holds: false }),
    locate: async () => {
      ++questions;
      return {
        files: [],
        places: files.map((file) => ({ kind: "file" as const, path: file })),
      };
    },
    onAppear: (location) => builds.push(location),
    onError: (error) => errors.push(error),
    openDirectoryWatch: (location, recursive, listener) => {
      const handle = backend.open(location, recursive, listener);
      return {
        on: (event, report) => handle.on(event, report),
        close: () => {
          handle.close();
          if (++closes === 1) throw retirement;
          if (closes === 3) throw obsolete;
        },
      };
    },
  });
  const follow = async (imports: string): Promise<void> => {
    watch.follow(imports);
    const pending = watch.pending;
    assert.ok(pending);
    await assert.doesNotReject(pending, "retirement escaped the answer");
    assert.equal(watch.pending, undefined);
  };
  try {
    await follow("initial");
    assert.equal(active().length, 2);
    for (const directory of directories) {
      fs.renameSync(directory, directory + "-former");
      fs.mkdirSync(directory);
    }
    await follow("replacement");
    assert.equal(closes, 2);
    assert.deepEqual(errors, [retirement]);
    assert.deepEqual(active(), backend.watches.slice(2));
    assert.equal(active().length, 2);

    refuse = true;
    await follow("again");
    assert.deepEqual(errors, [retirement, reading]);
    refuse = false;
    await follow("again");
    assert.equal(questions, 4);
    const target = files[1]!;
    fs.writeFileSync(target, "");
    backend.watches[1]!.listener("rename", "next.ts");
    assert.equal(watch.pending, undefined, "the old subscription is retired");
    active()[1]!.listener("rename", "next.ts");
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(builds, [target]);
    assert.deepEqual(errors, [retirement, reading, obsolete]);
    assert.equal(active().length, 1);
  } finally {
    watch.close();
  }
  assert.equal(active().length, 0);
}
