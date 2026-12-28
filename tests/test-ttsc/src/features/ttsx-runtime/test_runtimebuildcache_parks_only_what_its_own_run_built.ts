import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a system store moves only its own run's build to a parked address.
 *
 * A request to park names two folders and is read back from a file. Moving a
 * folder the run does not own would take a user's files, and an address outside
 * the store would leave a build nobody collects. Each row changes one part of a
 * request that is valid otherwise.
 *
 * 1. Park a valid request read from a run and one of the launcher itself.
 * 2. Change one part of the request, the run or the store at a time: nothing moves
 *    and the target stays as it was.
 * 3. Replace a build by a job without a checksum and by one of another variant.
 *    The outputs move and the replaced build stays.
 * 4. Put a folder beside a saved request and require its outputs to move.
 *
 * @evidence contracts/testing.md#behavioral-verification The production store moves real folders, and the test looks at both ends of each move.
 * @evidence contracts/testing.md#independent-expectations The test writes every folder name in the layout a run uses and names the part each row breaks.
 * @evidence contracts/testing.md#distinguishing-cases Two valid requests move; a foreign area, generation, address, occupied target, job and guard refuse one at a time.
 * @evidence contracts/testing.md#execution-ownership This source unit owns one temporary tree and starts no process.
 */
export function test_runtimebuildcache_parks_only_what_its_own_run_built(): void {
  const root = TestProject.tmpdir("ttsx-park-request-");
  const store = path.join(root, "store");
  const pending = `${"b".repeat(64)}.pending`;
  interface Attempt {
    run: string;
    request: RuntimeBuildCache.ParkRequest;
    recorded: boolean;
    store?: string;
    runDir?: string;
    refuses?: string;
  }
  let sequence = 0;
  /** Whether a request valid but for `change` moved its outputs. */
  const parks = (change?: (attempt: Attempt) => void): boolean => {
    const run = path.join(root, `run-${++sequence}`);
    const outputs = path.join(
      run,
      "deps",
      "a".repeat(16),
      `gen-${"c".repeat(32)}`,
    );
    const attempt: Attempt = {
      run,
      request: {
        outputs,
        parked: path.join(store, pending, `1-1-${crypto.randomUUID()}`),
        job: { format: "ttsx-runtime-parked-v2", emitDir: outputs },
      },
      recorded: true,
      store,
      runDir: run,
    };
    change?.(attempt);
    const { request } = attempt;
    fs.mkdirSync(request.outputs, { recursive: true });
    const output = path.join(request.outputs, "main.js");
    fs.writeFileSync(output, "built");
    const moved = RuntimeBuildCache.park(
      request,
      attempt.runDir,
      attempt.store,
      (directory) => directory !== attempt.refuses,
      attempt.recorded,
    );
    assert.equal(fs.existsSync(output), !moved);
    if (moved)
      assert.deepEqual(
        [
          fs.readFileSync(
            path.join(request.parked, "outputs", "main.js"),
            "utf8",
          ),
          JSON.parse(
            fs.readFileSync(path.join(request.parked, "job.json"), "utf8"),
          ),
        ],
        ["built", request.job],
      );
    else
      assert.equal(
        fs.existsSync(path.join(request.parked, "job.json")),
        false,
        "a refused request writes nothing",
      );
    return moved;
  };
  /** Put the outputs elsewhere, with a job that names them. */
  const from =
    (...segments: string[]) =>
    (attempt: Attempt): void => {
      attempt.request.outputs = path.join(attempt.run, ...segments);
      attempt.request.job = {
        format: "ttsx-runtime-parked-v2",
        emitDir: attempt.request.outputs,
      };
    };
  const to =
    (...segments: string[]) =>
    (attempt: Attempt): void => {
      attempt.request.parked = path.join(...segments);
    };

  assert.equal(parks(), true);
  const entry = from("fs", "0", "emit");
  assert.equal(
    parks((attempt) => {
      entry(attempt);
      attempt.recorded = false;
    }),
    true,
    "the launcher parks its own entry build",
  );

  const key = "a".repeat(16);
  const generation = `gen-${"c".repeat(32)}`;
  const address = `1-1-${crypto.randomUUID()}`;
  const rows: [name: string, change: (attempt: Attempt) => void][] = [
    ["an entry build named by a saved request", entry],
    ["another area", from("tmp", key, generation)],
    ["another project key", from("deps", "a", generation)],
    ["another generation name", from("deps", key, "gen-1")],
    ["a folder inside a generation", from("deps", key, generation, "lib")],
    ["another run", from("..", "other-run", "deps", key, generation)],
    [
      "a run spelled through its parent",
      (attempt) => {
        attempt.request.outputs = `${attempt.run}${path.sep}.${path.sep}deps${path.sep}${key}${path.sep}${generation}`;
        attempt.request.job = {
          format: "ttsx-runtime-parked-v2",
          emitDir: attempt.request.outputs,
        };
      },
    ],
    ["an address outside the store", to(root, pending, address)],
    ["an address below another", to(store, "deep", pending, address)],
    ["a container of another name", to(store, "b.pending", address)],
    ["an address of another name", to(store, pending, "build")],
    [
      "a carried build whose job is a folder",
      (attempt) => {
        attempt.request.carried = `${attempt.request.outputs}.parked-${crypto.randomUUID()}`;
        fs.mkdirSync(path.join(attempt.request.carried, "job.json"), {
          recursive: true,
        });
      },
    ],
    [
      "an occupied address",
      (attempt) => fs.mkdirSync(attempt.request.parked, { recursive: true }),
    ],
    [
      "a job of another format",
      (attempt) => {
        attempt.request.job = {
          format: "other",
          emitDir: attempt.request.outputs,
        };
      },
    ],
    [
      "a job of another build",
      (attempt) => {
        attempt.request.job = {
          format: "ttsx-runtime-parked-v2",
          emitDir: attempt.run,
        };
      },
    ],
    ["no job", (attempt) => (attempt.request.job = undefined)],
    ["no run", (attempt) => (attempt.runDir = undefined)],
    ["no store", (attempt) => (attempt.store = undefined)],
    ["a refused run", (attempt) => (attempt.refuses = attempt.run)],
    [
      "a refused address",
      (attempt) => (attempt.refuses = attempt.request.parked),
    ],
    [
      "refused outputs",
      (attempt) => (attempt.refuses = attempt.request.outputs),
    ],
    [
      "a refused folder inside the outputs",
      (attempt) => {
        attempt.refuses = path.join(attempt.request.outputs, "lib");
        fs.mkdirSync(attempt.refuses, { recursive: true });
      },
    ],
  ];
  for (const [name, change] of rows) assert.equal(parks(change), false, name);

  // Only a job of the same variant retires the build it replaces.
  const native = (directory: string): string => {
    const { dev, ino } = fs.lstatSync(directory, { bigint: true });
    return `${dev}:${ino}`;
  };
  const prior = path.join(store, pending, `0-1-${crypto.randomUUID()}`);
  fs.mkdirSync(path.join(prior, "outputs"), { recursive: true });
  fs.writeFileSync(path.join(prior, "job.json"), "{}");
  const replacing =
    (sealed: boolean) =>
    (attempt: Attempt): void => {
      const { outputs } = attempt.request;
      fs.mkdirSync(outputs, { recursive: true });
      attempt.request.replacement = {
        outputIdentity: native(outputs),
        prior: [
          {
            directory: prior,
            identity: `${native(prior)}/${native(path.join(prior, "outputs"))}`,
          },
        ],
      };
      const job = {
        format: "ttsx-runtime-parked-v2",
        identity: "another request",
        emitDir: outputs,
        outputStamp: "",
        recorded: true,
        result: { status: 0, stdout: "", stderr: "", diagnostics: [] },
      };
      attempt.request.job = sealed
        ? {
            ...job,
            checksum: crypto
              .createHash("sha256")
              .update(JSON.stringify(job))
              .digest("hex"),
          }
        : job;
    };
  for (const sealed of [false, true]) {
    assert.equal(parks(replacing(sealed)), true);
    assert.deepEqual(fs.readdirSync(prior).sort(), ["job.json", "outputs"]);
  }

  // A folder among the saved requests hides none of them.
  const run = path.join(root, "saved");
  const outputs = path.join(run, "deps", key, generation);
  const parked = path.join(store, pending, `2-1-${crypto.randomUUID()}`);
  fs.mkdirSync(outputs, { recursive: true });
  fs.mkdirSync(path.join(run, "parks", "0.json"), { recursive: true });
  fs.writeFileSync(
    path.join(run, "parks", "1.json"),
    JSON.stringify({
      outputs,
      parked,
      job: { format: "ttsx-runtime-parked-v2", emitDir: outputs },
    }),
  );
  RuntimeBuildCache.parkRequested(run, store, () => true);
  assert.equal(fs.existsSync(outputs), false);
  assert.ok(fs.existsSync(path.join(parked, "outputs")));
}
