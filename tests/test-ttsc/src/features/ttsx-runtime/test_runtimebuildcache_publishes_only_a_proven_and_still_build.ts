import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildAdmission } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildAdmission";
import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import type { TtscBuildResult } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildResult";
import { TestProject } from "../../../../utils/src/TestProject";

/** One request's edges, each of which a row can replace. */
interface Edges {
  proof: "snapshot" | "replay";
  name: string;
  admitted: boolean;
  /** Answers of the replays, in order; an exhausted list answers "holds". */
  answers: (string | undefined)[];
  record: (result: TtscBuildResult) => TtscBuildResult;
  /** Runs inside the build, after its outputs were written. */
  after: (emitDir: string, edges: Edges) => void;
  change: (result: TtscBuildResult, emitDir: string) => TtscBuildResult;
  defer: boolean;
}

/**
 * Verifies a build enters the store only when its proof and its outputs held
 * still, and leaves it with every path in the new run's folder.
 *
 * A build that was refused once must not answer later, when the same request
 * would be admitted. So each refused build is asked for again by a request that
 * nothing refuses, and that request must build.
 *
 * 1. Refuse or move one fact while a build is published; ask again.
 * 2. Rewrite the outputs between two reads of a deferred publication, and let one
 *    fail: both report it, finish and free the request.
 * 3. Follow the order in which moved inputs are asked first.
 * 4. Restore and adopt a build and compare each path with the new folder.
 * 5. Park a build whose outputs are gone: nothing stays in the store.
 *
 * @evidence contracts/testing.md#behavioral-verification The production store publishes, restores and parks real files; the count of builds, the reported reason and the store's folders show each outcome.
 * @evidence contracts/testing.md#independent-expectations The test names every folder, output and moved input, so each expected path and order follows from the scenario.
 * @evidence contracts/testing.md#distinguishing-cases An admitted build is stored and reused under either proof; each other row changes one fact and must build again.
 * @evidence contracts/testing.md#execution-ownership This source unit owns one temporary tree and starts no process.
 */
export async function test_runtimebuildcache_publishes_only_a_proven_and_still_build(): Promise<void> {
  const root = TestProject.tmpdir("ttsx-publication-");
  let sequence = 0;
  const request = (
    directory: string,
    change: Partial<Edges> = {},
  ): {
    built: boolean;
    decisions: string[];
    /** The inputs each replay was told to ask first. */
    asked: string[][];
    emitDir: string;
    result: TtscBuildResult;
    publication: RuntimeBuildCache.Publication | undefined;
  } => {
    const edges: Edges = {
      proof: "snapshot",
      name: "request",
      admitted: true,
      answers: [],
      record: (result) => result,
      after: () => {},
      change: (result) => result,
      defer: false,
      ...change,
    };
    const emitDir = path.join(root, `run-${++sequence}`, "emit");
    fs.mkdirSync(emitDir, { recursive: true });
    const decisions: string[] = [];
    const asked: string[][] = [];
    let built = false;
    let publication: RuntimeBuildCache.Publication | undefined;
    const result = RuntimeBuildCache.run({
      directory,
      emitDir,
      capture: () => (edges.proof === "snapshot" ? edges.name : undefined),
      identity: () => (edges.proof === "replay" ? edges.name : undefined),
      replay: (_result, _emitDir, first) => {
        asked.push([...(first ?? [])]);
        return edges.answers.shift();
      },
      admit: () => edges.admitted,
      record: (fresh) => edges.record(fresh),
      recordParked: (parked) => parked,
      defer: edges.defer ? (value) => (publication = value) : undefined,
      onDecision: ({ outcome, reason }) =>
        decisions.push(reason === undefined ? outcome : `${outcome} ${reason}`),
      build: () => {
        built = true;
        const output = path.join(emitDir, "main.js");
        // Exclusive, so a file a refused restore left behind fails the build.
        fs.writeFileSync(output, "built", { flag: "wx" });
        const fresh = edges.change(
          {
            status: 0,
            diagnostics: [],
            stdout: "",
            stderr: "",
            emittedSources: { [output]: [path.join(root, "main.ts")] },
            compilerObservations: {},
          },
          emitDir,
        );
        edges.after(emitDir, edges);
        return fresh;
      },
    });
    return { built, decisions, asked, emitDir, result, publication };
  };
  const store = (): string => path.join(root, `store-${++sequence}`);

  // 1. What refuses a publication, under either proof.
  const outside = path.join(root, "outside");
  fs.mkdirSync(outside);
  const rows: [name: string, reason: string, change: Partial<Edges>][] = [
    ["nothing", "recorded", {}],
    [
      "a refused producer",
      "not-recorded producer-proof-refused",
      { admitted: false },
    ],
    [
      "a request that changed during the build",
      "not-recorded inputs-changed",
      { after: (_emitDir, edges) => (edges.name = "changed") },
    ],
    [
      "a linked output folder",
      "not-recorded cache-publication-io-or-output-failure",
      {
        after: (emitDir) =>
          fs.symlinkSync(outside, path.join(emitDir, "linked"), "junction"),
      },
    ],
    [
      "no output",
      "not-recorded no-emitted-outputs",
      {
        after: (emitDir) => fs.rmSync(path.join(emitDir, "main.js")),
        change: (result) => ({ ...result, emittedSources: undefined }),
      },
    ],
  ];
  for (const proof of ["snapshot", "replay"] as const)
    for (const [name, reason, change] of rows) {
      const directory = store();
      const first = request(directory, { proof, ...change });
      assert.deepEqual(
        [first.built, first.decisions.at(-1)],
        [true, reason],
        `${name}, ${proof}`,
      );
      const second = request(directory, { proof });
      assert.equal(second.built, name !== "nothing", `${name}, ${proof}`);
      assert.equal(second.result.status, 0);
    }

  // 2. A deferred publication that cannot finish still ends the request.
  const failure = "not-recorded cache-publication-io-or-output-failure";
  const many = 513;
  const unfinished: [string, Partial<Edges>][] = [
    [
      "outputs rewritten between two batches of reads",
      {
        after: (emitDir) => {
          for (let index = 1; index < many; ++index)
            fs.writeFileSync(path.join(emitDir, `${index}.js`), "built");
        },
      },
    ],
    [
      "a record that throws",
      {
        record: () => {
          throw new Error("unreadable input");
        },
      },
    ],
  ];
  for (const [name, change] of unfinished) {
    const directory = store();
    const first = request(directory, { ...change, defer: true });
    const lock = path.join(
      directory,
      fs.readdirSync(directory).find((entry) => entry.endsWith(".lock"))!,
    );
    assert.equal(
      RuntimeBuildAdmission.tryEnter(lock),
      undefined,
      "an unfinished publication holds its request",
    );
    for (;;) {
      const step = first.publication!.step();
      if (step === true) break;
      if (step === false) continue;
      await step;
      // The first batch is read; the last one still has to be.
      for (const entry of fs.readdirSync(first.emitDir))
        fs.writeFileSync(path.join(first.emitDir, entry), "rewritten");
    }
    assert.equal(first.decisions.at(-1), failure, name);
    const held = RuntimeBuildAdmission.tryEnter(lock);
    assert.ok(held, `${name}: the request is free`);
    held.release();
    first.publication!.park();
    assert.equal(request(directory).built, true, name);
  }

  // 3. The inputs that moved last are asked first, by any later request.
  const ordered = store();
  const asks = (...answers: (string | undefined)[]): string[][] =>
    request(ordered, { proof: "replay", answers }).asked;
  assert.deepEqual(asks(), [[]]);
  assert.deepEqual(asks("a"), [[], ["a"]]);
  assert.deepEqual(asks("b"), [["a"], ["b", "a"]]);
  assert.deepEqual(asks("a"), [
    ["b", "a"],
    ["a", "b"],
  ]);
  assert.deepEqual(asks(), [["a", "b"]]);
  const names = Array.from({ length: 16 }, (_, index) => `moved-${index}`);
  for (const name of names) asks(name);
  assert.deepEqual(asks(), [[...names].reverse()], "the latest sixteen stay");
  const order = path.join(
    ordered,
    fs.readdirSync(ordered).find((entry) => entry.endsWith(".moved.json"))!,
  );
  for (const torn of ["{", '{"0":"a"}', '["a",1]']) {
    fs.writeFileSync(order, torn);
    assert.deepEqual(asks(), [[]], torn);
  }

  // 4. A build carries its folder's paths to the run that takes it.
  const carries: Partial<Edges> = {
    change: (result, emitDir) => ({
      ...result,
      stdout: `wrote ${emitDir}, then ${emitDir}`,
      stderr: `warned in ${emitDir}`,
      emittedFiles: [path.join(emitDir, "main.js")],
      emittedSourceProofFailures: {
        [path.join(emitDir, "main.js.map")]: "no source",
      },
    }),
  };
  for (const defer of [false, true]) {
    const directory = store();
    const producer = request(directory, { ...carries, defer });
    producer.publication?.park();
    const consumer = request(directory, { defer });
    const { result, emitDir } = consumer;
    assert.equal(consumer.built, false);
    assert.deepEqual(
      {
        stdout: result.stdout,
        stderr: result.stderr,
        emittedFiles: result.emittedFiles,
        emittedSources: result.emittedSources,
        failures: result.emittedSourceProofFailures,
        text: fs.readFileSync(path.join(emitDir, "main.js"), "utf8"),
      },
      {
        stdout: `wrote ${emitDir}, then ${emitDir}`,
        stderr: `warned in ${emitDir}`,
        // A record does not list the files its bundle already names.
        emittedFiles: defer ? [path.join(emitDir, "main.js")] : undefined,
        emittedSources: {
          [path.join(emitDir, "main.js")]: [path.join(root, "main.ts")],
        },
        failures: { [path.join(emitDir, "main.js.map")]: "no source" },
        text: "built",
      },
      defer ? "adopted" : "restored",
    );
    const escaping = store();
    request(escaping, {
      defer,
      change: (fresh) => ({
        ...fresh,
        emittedSourceProofFailures: { [path.join(outside, "a.js")]: "moved" },
      }),
    }).publication?.park();
    assert.equal(request(escaping, { defer }).built, true, "an outside path");
  }

  // 5. A build whose outputs are gone leaves no parked folder.
  const parked = path.join(root, "parked", "build");
  assert.equal(
    RuntimeBuildCache.park({
      outputs: path.join(root, "absent"),
      parked,
      job: { format: "ttsx-runtime-parked-v1" },
    }),
    false,
  );
  assert.equal(fs.existsSync(parked), false);
}
