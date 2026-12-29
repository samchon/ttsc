import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createBareProject } from "../../internal/metro-cache";
import { TestMetroRuntime } from "../../internal/metro-runtime";

/**
 * Verifies a snapshot reader never loses a recorded project, whichever way a
 * compaction in another process interleaves with its reads.
 *
 * A compaction renames each worker file to a claimed name, publishes the merged
 * main file, and only then removes the claimed copy. A listing taken during a
 * rename may return the file under neither name. A reader that trusted such a
 * pass would hold the project in neither place it looks, and Metro would reuse
 * cached transforms after a root file joined that project.
 *
 * 1. Record one project, compact it, and keep the directory after each change.
 * 2. Replay the reader over those directories under every schedule: each read may
 *    find the compaction at the same step or any later one, and a listing may
 *    span several steps.
 * 3. Require the complete state or `undefined` from every schedule, and
 *    `undefined` after eight lock checks and eight pauses of 5 ms when the
 *    compaction never finishes.
 * 4. Hold the lock on disk and require the same from the default reads, whose
 *    pauses really block.
 *
 * @evidence contracts/testing.md#behavioral-verification The real prepareSnapshot compacts a real project through recording write operations. The real readSnapshotState then reads the recorded directories, and every schedule must return the recorded state or undefined. The default reads and pauses then meet a lock directory on disk.
 * @evidence contracts/testing.md#independent-expectations The project was recorded before the first read, so a trusted state that lacks it is wrong in every schedule. The epoch comes from the uncompacted directory. The six steps, eight lock checks, eight pauses and zero listings are authored from the documented protocol.
 * @evidence contracts/testing.md#distinguishing-cases Every ordering of the reads with the six steps runs, including listings that lose a renamed file and a compaction that stops while it holds the lock. Dropping either check after the pass, the lock or the main text, accepts a schedule that lost the project. On disk, a held lock gives undefined no sooner than half of the eight pauses, which a default that does not wait fails, and a released lock gives the recorded state.
 * @evidence contracts/testing.md#execution-ownership Unit layer: one real compaction in a temporary project, then in-memory reads and one lock directory on disk. No second process runs; the recorded steps stand for the concurrent compactor.
 */
export const test_snapshot_reader_keeps_inputs_across_concurrent_compaction =
  async () => {
    const fingerprint = await TestMetroRuntime.loadFingerprint();
    const root = createBareProject();
    fingerprint.prepareSnapshot(root);
    // Without a run nothing proves that a key walked the project.
    fingerprint.createSnapshotRecorder().record({
      project: fingerprint.resolveProjectView({ projectRoot: root }),
    });

    // 1. One image per step another process could observe. Names no reader
    // opens, temporary documents and all of the lock but its held place, are
    // left out.
    const cache = path.join(root, "node_modules/.cache/ttsc/metro");
    const directory = path.join(cache, "snapshot");
    const locks = path.join(directory, "snapshot-compaction.lock.v3");
    const lock = path.join(locks, "current");
    const image = (): Map<string, string | null> =>
      new Map(
        [cache, directory, locks]
          .flatMap((parent) =>
            fs
              .readdirSync(parent, { withFileTypes: true })
              .map((entry) => [path.join(parent, entry.name), entry] as const),
          )
          .filter(
            ([file]) =>
              !file.endsWith(".tmp") &&
              (path.dirname(file) !== locks || file === lock),
          )
          .map(
            ([file, entry]) =>
              [
                file,
                entry.isDirectory() ? null : fs.readFileSync(file, "utf8"),
              ] as const,
          )
          .sort(([left], [right]) => (left < right ? -1 : 1)),
      );
    const steps = [image()];
    const recording =
      <Args extends unknown[], Result>(change: (...args: Args) => Result) =>
      (...args: Args): Result => {
        const result = change(...args);
        const next = image();
        if (JSON.stringify([...next]) !== JSON.stringify([...steps.at(-1)!]))
          steps.push(next);
        return result;
      };
    const expected = fingerprint.readSnapshotState(root);
    assert.deepEqual(expected.projects, [path.join(root, "tsconfig.json")]);
    fingerprint.prepareSnapshot(root, {
      mkdirSync: recording(fs.mkdirSync),
      renameSync: recording(fs.renameSync),
      rmSync: recording(fs.rmSync),
      writeFileSync: recording(fs.writeFileSync),
    });
    assert.equal(
      steps.length,
      6,
      "pending, locked, claimed, published, removed, released",
    );
    assert.deepEqual(fingerprint.readSnapshotState(root), expected);

    // The reads of one reader over the recorded steps. `advance` moves the
    // compaction on before each read, and once more while a listing runs.
    // `attempt` hears the step at which the reader starts over.
    const read = (
      advance: (step: number) => number,
      attempt: (step: number) => void = () => undefined,
    ) => {
      let step = 0;
      let locks = 0;
      let listings = 0;
      let starting = false;
      const pauses: number[] = [];
      const state = fingerprint.readSnapshotState(root, {
        existsSync: (file: string) => {
          step = advance(step);
          if (starting) attempt(step);
          starting = false;
          if (file === lock) locks += 1;
          return steps[step]!.has(file);
        },
        pause: (milliseconds: number) => {
          pauses.push(milliseconds);
          starting = true;
        },
        readFileSync: (file: string) => {
          step = advance(step);
          const text = steps[step]!.get(file);
          if (typeof text === "string") return text;
          throw Object.assign(new Error(file), { code: "ENOENT" });
        },
        readdirSync: (parent: string) => {
          const from = (step = advance(step));
          step = advance(step);
          listings += 1;
          const spanned = steps.slice(from, step + 1);
          return [...spanned[0]!.keys()]
            .filter((file) => path.dirname(file) === parent)
            .filter((file) => spanned.every((names) => names.has(file)))
            .map((file) => path.basename(file));
        },
      });
      return { listings, locks, pauses, state };
    };

    // 2. Depth-first over every choice the reads offer. The reader keeps
    // nothing between attempts, so a later attempt that starts at a step another
    // schedule already explored with as many attempts left ends there.
    const chosen: number[] = [];
    const explored = new Map<string, string>();
    const known = new Error("explored");
    let trusted = 0;
    let schedules = 0;
    do {
      const offered: number[] = [];
      let attempts = 0;
      const outcome = (() => {
        try {
          return read(
            (step) => {
              const choice = (chosen[offered.length] ??= 0);
              offered.push(steps.length - step);
              return step + choice;
            },
            (step) => {
              const key = `${++attempts} ${step}`;
              const history = chosen.slice(0, offered.length).join(" ");
              if (!explored.has(key)) explored.set(key, history);
              if (explored.get(key) !== history) throw known;
            },
          );
        } catch (error) {
          if (error === known) return undefined;
          throw error;
        }
      })();
      schedules += 1;
      if (outcome?.state !== undefined) {
        trusted += 1;
        assert.deepEqual(
          outcome.state,
          expected,
          `schedule ${chosen.join(" ")}`,
        );
      }
      chosen.length = offered.length;
      while (chosen.length !== 0) {
        const last = chosen.pop()! + 1;
        if (last < offered[chosen.length]!) {
          chosen.push(last);
          break;
        }
      }
    } while (chosen.length !== 0);
    assert.ok(schedules > 1_000, `${schedules} schedules`);
    assert.ok(trusted > 0);

    // 3. A compaction that stopped with the lock held.
    assert.deepEqual(
      read(() => 1),
      {
        listings: 0,
        locks: 8,
        pauses: [5, 5, 5, 5, 5, 5, 5, 5],
        state: undefined,
      },
    );

    // 4. The default reads and pauses meet the same lock, and end without it.
    // The unit guard shortens each of the eight pauses to a millisecond, and a
    // system may end one early, so half of it is what tells a wait from none. A
    // slow machine only adds to it.
    fs.mkdirSync(lock);
    const started = performance.now();
    assert.equal(fingerprint.readSnapshotState(root), undefined);
    assert.ok(performance.now() - started >= 4, "the default pause blocks");
    fs.rmdirSync(lock);
    assert.deepEqual(fingerprint.readSnapshotState(root), expected);
  };
