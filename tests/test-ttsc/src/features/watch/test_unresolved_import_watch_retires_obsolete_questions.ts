import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { UnresolvedImportWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/UnresolvedImportWatch";
import { TestProject } from "../../../../utils/src/TestProject";
import { authorDirectoryWatches } from "../../internal/authorDirectoryWatches";

/**
 * Verifies a failed lookup keeps only applicable subscriptions (#3526).
 *
 * 1. Index two missing files, then fail a new lookup and one close.
 * 2. Deliver late events and retry with two files in one directory.
 * 3. Create one file and fail a recheck. The other must still be heard.
 * 4. Clear the question with an event queued and check every close count.
 *
 * @evidence contracts/testing.md#behavioral-verification The watch follows authored compiler reports over real directories. Recorded handles expose late events, close attempts and failures.
 * @evidence contracts/testing.md#independent-expectations Neither old directory has a current place after replacement fails. One shared directory still has a missing file after the first arrival. Event delivery tests name ownership but cannot measure retained memory.
 * @evidence contracts/testing.md#distinguishing-cases A failed replacement, successful retry, failed recheck and empty report distinguish when the last observation applies. The retirement unit covers registration failure.
 * @evidence contracts/testing.md#execution-ownership The test-ttsc unit runner discovers this export. In-process callbacks supply the compiler and directory watches.
 */
export async function test_unresolved_import_watch_retires_obsolete_questions(): Promise<void> {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-obsolete-"));
  const directory = (name: string): string => {
    const location = path.join(root, name);
    fs.mkdirSync(location);
    return location;
  };
  const first = directory("first");
  const second = directory("second");
  const shared = directory("shared");
  const old = path.join(first, "old.ts");
  const one = path.join(shared, "one.ts");
  const two = path.join(shared, "two.ts");
  const backend = authorDirectoryWatches();
  const retirement = new Error("close failed");
  const lookup = new Error("lookup failed");
  const errors: unknown[] = [];
  const builds: (string | undefined)[] = [];
  const closes: string[] = [];
  let shutdown = false;
  let answer: string[] | undefined = [old, path.join(second, "old.ts")];
  const watch = new UnresolvedImportWatch({
    hears: () => () => false,
    holds: () => false,
    inspect: () => ({ directories: [], holds: false }),
    locate: async () => {
      if (answer === undefined) throw lookup;
      return {
        files: [],
        places: answer.map((file) => ({ kind: "file" as const, path: file })),
      };
    },
    onAppear: (location) => builds.push(location),
    onError: (error) => errors.push(error),
    openDirectoryWatch: (location, recursive, listener) => {
      const handle = backend.open(location, recursive, listener);
      return {
        on: (event, report) => handle.on(event, report),
        close: () => {
          closes.push(location);
          handle.close();
          if (!shutdown && location === first) throw retirement;
        },
      };
    },
  });
  const follow = async (question: string): Promise<void> => {
    watch.follow(question);
    const pending = watch.pending;
    assert.ok(pending);
    await pending;
    assert.equal(watch.pending, undefined);
  };
  try {
    await follow("old");
    assert.equal(backend.watches.length, 2);
    assert.equal(watch.hear(path.join(first, "other.ts")), false);
    assert.equal(watch.pending, undefined);
    answer = undefined;
    await follow("new");
    assert.deepEqual(closes, [first, second], "obsolete watches survived");
    assert.equal(errors.length, 2);
    assert.ok(errors.includes(lookup));
    assert.ok(errors.includes(retirement));

    for (const handle of backend.watches) {
      handle.listener("rename", "old.ts");
      handle.fail(new Error("late failure"));
    }
    assert.equal(watch.hear(old), false);
    assert.equal(watch.pending, undefined);
    assert.deepEqual(builds, []);
    answer = [one, two];
    await follow("new");
    assert.equal(backend.watches.length, 3);
    const current = backend.watches[2]!;
    assert.equal(current.location, shared);
    current.listener("rename", "other.ts");
    assert.equal(watch.hear(old), false);
    assert.equal(watch.pending, undefined);

    fs.writeFileSync(one, "");
    current.listener("rename", "one.ts");
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(builds, [one]);
    answer = undefined;
    await follow("new");
    assert.equal(errors.length, 3);
    assert.equal(errors[2], lookup);
    assert.equal(watch.hear(one), false);
    assert.equal(watch.pending, undefined);
    assert.ok(current.active);
    current.listener("rename", "two.ts");
    assert.ok(watch.pending);
    assert.equal(watch.hear(two), true);

    watch.follow("");
    assert.equal(watch.pending, undefined, "the empty report left work queued");
    assert.equal(watch.hear(two), false);
    current.listener("rename", "two.ts");
    assert.equal(watch.pending, undefined);
    assert.deepEqual(builds, [one]);
    assert.deepEqual(closes, [first, second, shared]);
  } finally {
    shutdown = true;
    watch.close();
  }
  assert.deepEqual(closes, [first, second, shared]);
}
