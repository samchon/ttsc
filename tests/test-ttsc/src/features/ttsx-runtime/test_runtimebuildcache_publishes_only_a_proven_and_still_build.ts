import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildAdmission } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildAdmission";
import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import type { TtscBuildResult } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildResult";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/** One request's edges, each of which a row can replace. */
interface Edges {
  /** What names the request; without it the request has no name. */
  name: string | undefined;
  admitted: boolean;
  /** Answers of the replays, in order; an exhausted list answers "holds". */
  answers: (string | undefined)[];
  record: (result: TtscBuildResult) => TtscBuildResult;
  /** Runs inside the build, after its outputs were written. */
  after: (emitDir: string, edges: Edges) => void;
  change: (result: TtscBuildResult, emitDir: string) => TtscBuildResult;
  defer: boolean | ((built: boolean, decisions: readonly string[]) => never);
  /** The store is a managed one, whose guard admits every folder. */
  managed: boolean;
  /** What a parked build keeps for its record. */
  state: unknown;
}

/**
 * Verifies a build enters the store only when its proof and its outputs held
 * still, and leaves it with every path in the new run's folder.
 *
 * A build that was refused once must not answer later, when the same request
 * would be admitted. So the same request follows each refused build, and it
 * must build again.
 *
 * 1. Refuse or move one fact after another while a build is published, then none.
 *    Ask for another request's build, for a build whose input moved, without a
 *    name and without a store: each builds, and only the moved one is
 *    replaced.
 * 2. Refuse a fresh or adopted publication, rewrite or remove outputs between
 *    deferred reads, or prevent the move of a parked build. Each failure frees
 *    the request.
 * 3. Follow the order in which moved inputs are asked first.
 * 4. Restore and adopt a build, compare each path with the new folder, and rewrite
 *    the restored output: the store keeps its own. Park a build whose outputs
 *    are gone: nothing stays in the store.
 *
 * @evidence contracts/testing.md#behavioral-verification The production store publishes, restores and parks real files; the count of builds, the reported reason and the store's folders show each outcome.
 * @evidence contracts/testing.md#independent-expectations The test names every folder, output and moved input, so each expected path and order follows from the scenario.
 * @evidence contracts/testing.md#distinguishing-cases Each refused build changes one fact. A parked transfer must reach the recipient without rebuilding. Both transfers hold admission until refusal and release it immediately afterwards.
 * @evidence contracts/testing.md#execution-ownership This source unit owns one temporary tree and starts no process.
 */
export async function test_runtimebuildcache_publishes_only_a_proven_and_still_build(): Promise<void> {
  const root = TestProject.tmpdir("ttsx-publication-");
  const ledger = new TestFailureLedger();
  let sequence = 0;
  const request = (
    directory: string | undefined,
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
      name: "request",
      admitted: true,
      answers: [],
      record: (result) => result,
      after: () => {},
      change: (result) => result,
      defer: false,
      managed: false,
      state: undefined,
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
      canChange: edges.managed ? () => true : undefined,
      parked: () => edges.state,
      identity: () => edges.name,
      replay: (_result, _emitDir, first) => {
        asked.push([...(first ?? [])]);
        return edges.answers.shift();
      },
      admit: () => edges.admitted,
      record: (fresh) => edges.record(fresh),
      recordParked: (parked) => parked,
      defer: edges.defer
        ? (value) => {
            if (typeof edges.defer === "function")
              edges.defer(built, decisions);
            publication = value;
          }
        : undefined,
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

  // 1. What refuses a publication.
  const outside = path.join(root, "outside");
  fs.mkdirSync(outside);
  const rows: [name: string, reason: string, change: Partial<Edges>][] = [
    // This one builds whatever the store holds, so no row stands before it.
    [
      "a refused producer",
      "not-recorded producer-proof-refused",
      { admitted: false },
    ],
    [
      "a failed producer",
      "not-recorded producer-failed",
      { change: (result) => ({ ...result, status: 1 }) },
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
      "a project marker the compiler did not write",
      "not-recorded cache-publication-io-or-output-failure",
      {
        managed: true,
        after: (emitDir) =>
          fs.writeFileSync(path.join(emitDir, "package.json"), "{}"),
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
    [
      "a build without observations",
      "not-recorded compiler-observations-unavailable",
      {
        change: (result) => ({ ...result, compilerObservations: undefined }),
      },
    ],
    [
      "an input that moved during the build",
      "not-recorded inputs-changed",
      { answers: ["main.ts"] },
    ],
    ["nothing", "recorded", {}],
  ];
  // The rows ask one store the same request, so a build it kept in spite of its
  // refusal answers the next row.
  const kept = store();
  let before = "an empty store";
  for (const [name, reason, change] of rows) {
    ledger.row(`${name}, after ${before}`, () => {
      const { built, decisions } = request(kept, change);
      assert.deepEqual([built, decisions.at(-1)], [true, reason]);
    });
    before = name;
  }
  ledger.row("the admitted build", () => {
    const { built, result } = request(kept);
    assert.deepEqual([built, result.status], [false, 0]);
  });

  // A stored build answers its own request alone.
  ledger.row("requests apart", () => {
    const directory = store();
    const built = (change: Partial<Edges>): boolean =>
      request(directory, change).built;
    assert.equal(built({ name: "one" }), true);
    assert.equal(built({ name: "two" }), true, "another request builds");
    assert.equal(built({ name: "one" }), false, "and evicts nothing");
    assert.equal(
      built({ name: "one", admitted: false }),
      true,
      "a refused producer proof",
    );
  });
  ledger.row("a request without a name", () => {
    const directory = store();
    for (let index = 0; index < 2; ++index) {
      const { built, decisions } = request(directory, { name: undefined });
      assert.deepEqual(
        [built, decisions],
        [true, ["ineligible build-identity-unavailable"]],
      );
    }
    assert.equal(fs.existsSync(directory), false, "it stores nothing");
  });
  ledger.row("a moved input replaces the stored build", () => {
    const directory = store();
    request(directory);
    const moved = request(directory, {
      answers: ["main.ts"],
      after: (emitDir) =>
        fs.writeFileSync(path.join(emitDir, "main.js"), "rebuilt"),
    });
    assert.equal(moved.built, true);
    const next = request(directory);
    assert.equal(next.built, false);
    assert.equal(
      fs.readFileSync(path.join(next.emitDir, "main.js"), "utf8"),
      "rebuilt",
    );
  });
  ledger.row("a linked store", () => {
    const target = store();
    const directory = store();
    fs.mkdirSync(target);
    fs.symlinkSync(target, directory, "junction");
    for (let index = 0; index < 2; ++index) {
      const { built, decisions } = request(directory);
      assert.deepEqual(
        [built, decisions.at(-1)],
        [true, "not-recorded aliased-cache-directory"],
      );
    }
    assert.deepEqual(
      fs.readdirSync(target).filter((entry) => !entry.endsWith(".lock")),
      [],
      "nothing is stored through the link",
    );
  });
  ledger.row("more outputs than one round reads", () => {
    const directory = store();
    const names = Array.from({ length: 300 }, (_, index) => `${index}.js`);
    request(directory, {
      after: (emitDir) => {
        for (const name of names)
          fs.writeFileSync(path.join(emitDir, name), name);
      },
    });
    const { built, emitDir } = request(directory);
    assert.equal(built, false);
    for (const name of names)
      assert.equal(fs.readFileSync(path.join(emitDir, name), "utf8"), name);
  });
  ledger.row("no store", () => {
    for (let index = 0; index < 2; ++index) {
      const { built, decisions } = request(undefined);
      assert.deepEqual(
        [built, decisions],
        [true, ["bypassed persistence-disabled"]],
      );
    }
  });

  // 2. A deferred publication that cannot finish still ends the request.
  const failure = "not-recorded cache-publication-io-or-output-failure";
  const many = 513;
  const crowded: Partial<Edges> = {
    after: (emitDir) => {
      for (let index = 1; index < many; ++index)
        fs.writeFileSync(path.join(emitDir, `${index}.js`), "built");
    },
  };
  const unfinished: [
    name: string,
    change: Partial<Edges>,
    /** Runs while the first batch is read. */
    meanwhile?: (emitDir: string) => void,
  ][] = [
    ["outputs rewritten between two batches of reads", crowded],
    [
      "outputs removed while a batch is read",
      crowded,
      (emitDir) => {
        for (const entry of fs.readdirSync(emitDir))
          fs.rmSync(path.join(emitDir, entry));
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
  for (const [name, change, meanwhile] of unfinished)
    await ledger.rowAsync(name, async () => {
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
        meanwhile?.(first.emitDir);
        await step;
        // The first batch is read; the last one still has to be.
        for (const entry of fs.readdirSync(first.emitDir))
          fs.writeFileSync(path.join(first.emitDir, entry), "rewritten");
      }
      assert.equal(first.decisions.at(-1), failure);
      const held = RuntimeBuildAdmission.tryEnter(lock);
      assert.ok(held, "the request is free");
      held.release();
      first.publication!.park();
      assert.equal(request(directory).built, true);
    });

  // A build that cannot be parked leaves the store without it.
  const unparkable: [
    name: string,
    change: Partial<Edges>,
    before?: (emitDir: string) => void,
  ][] = [
    ["a state no document can hold", { state: 1n }],
    [
      "outputs removed before the move",
      {},
      (emitDir) => fs.rmSync(emitDir, { recursive: true }),
    ],
    [
      "a file in place of the output folder",
      {
        after: (emitDir) => {
          fs.rmSync(emitDir, { recursive: true });
          fs.writeFileSync(emitDir, "occupied");
        },
      },
    ],
  ];
  for (const [name, change, before] of unparkable)
    ledger.row(name, () => {
      const directory = store();
      const first = request(directory, { ...change, defer: true });
      before?.(first.emitDir);
      first.publication!.park();
      assert.equal(first.decisions.at(-1), failure);
      const parked = fs
        .readdirSync(directory)
        .filter((entry) => entry.endsWith(".pending"))
        .flatMap((entry) => fs.readdirSync(path.join(directory, entry)));
      assert.deepEqual(parked, []);
      assert.equal(request(directory).built, true);
    });

  // Adoption takes its own admission outside the fresh producer's finally.
  for (const source of ["transfer", "adoption"]) {
    ledger.row(`a refused ${source} releases admission`, () => {
      const directory = store();
      const parked = source === "adoption";
      if (parked) request(directory, { defer: true }).publication!.park();
      let lock: string | undefined;
      const refused = new Error("transfer refused");
      assert.throws(
        () =>
          request(directory, {
            defer: (built, decisions) => {
              assert.equal(built, !parked);
              assert.equal(decisions.includes("reused parked"), parked);
              const name = fs
                .readdirSync(directory)
                .find((file) => file.endsWith(".lock"));
              assert.ok(name);
              lock = path.join(directory, name);
              const early = RuntimeBuildAdmission.tryEnter(lock);
              early?.release();
              assert.equal(early, undefined, "admission ended before transfer");
              throw refused;
            },
          }),
        (error: unknown) => error === refused,
      );
      assert.ok(lock);
      const held = RuntimeBuildAdmission.tryEnter(lock);
      assert.ok(held, `refused ${source} kept the request`);
      held.release();
    });
  }

  // 3. The inputs that moved last are asked first, by any later request.
  ledger.row("the order of moved inputs", () => {
    const ordered = store();
    const asks = (...answers: (string | undefined)[]): string[][] =>
      request(ordered, { answers }).asked;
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
    for (const torn of ["{", '{"0":"a"}', '["a",1]'])
      ledger.row(`a torn order ${torn}`, () => {
        fs.writeFileSync(order, torn);
        assert.deepEqual(asks(), [[]]);
      });
  });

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
    ledger.row(defer ? "adopted" : "restored", () => {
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
      );
      if (defer) return;
      // The run owns its copy, so its program cannot change the store.
      fs.writeFileSync(path.join(emitDir, "main.js"), "rewritten");
      const next = request(directory);
      assert.equal(next.built, false);
      assert.equal(
        fs.readFileSync(path.join(next.emitDir, "main.js"), "utf8"),
        "built",
      );
    });
    ledger.row(`an outside path, ${defer ? "parked" : "stored"}`, () => {
      const directory = store();
      request(directory, {
        defer,
        change: (fresh) => ({
          ...fresh,
          emittedSourceProofFailures: { [path.join(outside, "a.js")]: "moved" },
        }),
      }).publication?.park();
      assert.equal(request(directory, { defer }).built, true);
    });
  }

  // A build whose outputs are gone leaves no parked folder.
  ledger.row("a parked build without outputs", () => {
    const parked = path.join(root, "parked", "build");
    assert.equal(
      RuntimeBuildCache.park({
        outputs: path.join(root, "absent"),
        parked,
        job: { format: "ttsx-runtime-parked-v2" },
      }),
      false,
    );
    assert.equal(fs.existsSync(parked), false);
  });
  ledger.throwIfFailed("The store kept or refused the wrong builds");
}
