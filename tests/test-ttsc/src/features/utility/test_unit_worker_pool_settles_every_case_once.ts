import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import type childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";

import { UnitWorkerPool } from "../../../../utils/src/internal/UnitWorkerPool";
import { expireTimer } from "../../../../utils/src/internal/expireTimer";

/**
 * Verifies the unit worker pool settles every case once, whatever happens to
 * its worker, and starts each worker the same way.
 *
 * 1. Let one lane meet every end a worker can have, and compare each outcome, its
 *    output, the workers it took and the exact start of each. An end after other
 *    files fails the run, and the file runs again in a new worker. Refuse the
 *    start itself, with and without streams, and let a worker end before its
 *    first case.
 * 2. Report refused deeds of the running case, of an earlier one during another
 *    case, of the last one after the last file, and of no known case. Each names
 *    its own case or none. Let one of an earlier case end the worker, and
 *    require the innocent file's own outcome.
 * 3. Let a case wait after its refused deed, and a worker stay after its last
 *    file, and require the end of both by the shorter limit.
 * 4. Let two cases wait for each other in a package that has more work than its
 *    neighbor, so only two overlapping workers of it finish. The folder above
 *    both workers' folders holds the same entries at every start. Then
 *    interrupt a run with two hanging workers.
 *
 * @evidence contracts/testing.md#behavioral-verification The real pool drives workers of the case's own over its pipe, log and process events, and outcomes arrive through its callbacks.
 * @evidence contracts/testing.md#independent-expectations Node's documentation fixes what a child reports: a code or a signal on close, an error when it cannot start, and any split of its bytes. Literal lists fix the outcome of each authored end.
 * @evidence contracts/testing.md#distinguishing-cases A signal, a successful exit, an end between two cases, an end before the first, a refused start, silence past the limit, a split report, a failing exit after the last case and no exit after it each differ from an ordinary settlement. The same end of a worker's first file and of a later one differ. A deed of the running file differs from one of a settled file and from one without a case, and the innocent case beside each keeps its outcome, also when the deed ends the worker. A second name of a temporary variable must not survive.
 * @evidence contracts/testing.md#execution-ownership An in-process unit; TestProject owns the folder, and the case ends each limit itself. What the worker does with a command belongs to test_unit_worker_isolates_and_reports_each_file.
 */
export async function test_unit_worker_pool_settles_every_case_once(): Promise<void> {
  const root = TestProject.tmpdir("ttsc-unit-worker-pool-");
  const settled = (worker: FakeWorker, name: string): void =>
    worker.report(returned(name));
  const run = async (
    names: string[],
    behaviors: Record<string, Behavior>,
    options: {
      size?: number;
      owner?: EventEmitter;
      /** How Node refuses each start. */
      refused?: { streams: boolean };
      grace?: number;
      limit?: number;
    } = {},
  ) => {
    const workers: FakeWorker[] = [];
    const outcomes: string[] = [];
    const outputs = new Map<string, string>();
    const broken: string[] = [];
    const explanations: string[] = [];
    const noticed = new Set<string>();
    /** What the run's folder holds at each start of a worker. */
    const lanes: string[][] = [];
    await UnitWorkerPool.run({
      cases: names.map((name) => ({
        file: path.join(root, "cases", `${name}.ts`),
        directory: path.join(root, name.split("_")[1]!),
      })),
      size: options.size ?? 1,
      root,
      environment: {
        KEPT: "1",
        TEMP: "outer",
        Tmp: "outer",
        tmpdir: "outer",
        UserProfile: "outer",
      },
      limit: options.limit ?? 200,
      grace: options.grace ?? 60_000,
      notice: 50,
      spawn: ((...request: Request) => {
        const worker = new FakeWorker(request, behaviors);
        workers.push(worker);
        lanes.push(fs.readdirSync(root).sort());
        if (options.refused) {
          const { streams } = options.refused;
          if (!streams) worker.stdio = undefined;
          worker.behave = () => undefined;
          setImmediate(() =>
            worker.emit(
              "error",
              new Error(`spawn node ${streams ? "ENOENT" : "EMFILE"}`),
            ),
          );
        }
        return worker;
      }) as unknown as typeof childProcess.spawn,
      owner: (options.owner ?? new EventEmitter()) as NodeJS.Process,
      onSettled: (unit, results, output) => {
        for (const { name, status } of results)
          outcomes.push(`${name} ${status}`);
        outputs.set(path.basename(unit.file, ".ts"), output);
      },
      onNotice: (unit) => noticed.add(path.basename(unit.file, ".ts")),
      onBroken: (message, explanation) => {
        broken.push(message);
        explanations.push(explanation);
      },
    });
    return {
      workers,
      outcomes,
      outputs,
      broken,
      explanations,
      noticed,
      lanes,
    };
  };

  const ends = await run(
    [
      "test_a_returns",
      "test_a_reports_in_parts",
      "test_a_exits",
      "test_a_is_killed",
      "test_a_breaks_the_next",
      "test_a_is_next",
      "test_a_hangs",
      "test_a_leaves_two_results",
      "test_a_fails_at_the_end",
    ],
    {
      test_a_reports_in_parts: (worker, name) => {
        const text = lines(returned(name));
        worker.channel.push(text.slice(0, 30));
        setImmediate(() => worker.channel.push(text.slice(30)));
      },
      test_a_exits: (worker) => worker.close(0, null),
      test_a_is_killed: (worker) => worker.close(null, "SIGKILL"),
      test_a_breaks_the_next: (worker, name) => {
        settled(worker, name);
        worker.behave = () => worker.close(5, null);
      },
      test_a_hangs: () => {
        void expireTimer(50).then(() => expireTimer(200));
      },
      test_a_leaves_two_results: (worker, name) =>
        worker.report({
          type: "settled",
          results: [
            { name, status: "returned", milliseconds: 1 },
            { name: "test_extra", status: "skipped", milliseconds: 1 },
          ],
        }),
      test_a_fails_at_the_end: (worker, name) => {
        settled(worker, name);
        worker.end = () => worker.close(4, null);
      },
    },
  );
  assert.deepEqual(ends.outcomes, [
    "test_a_returns returned",
    "test_a_reports_in_parts returned",
    "test_a_exits failed",
    "test_a_is_killed failed",
    "test_a_breaks_the_next returned",
    "test_a_is_next returned",
    "test_a_hangs failed",
    "test_a_leaves_two_results returned",
    "test_extra skipped",
    "test_a_fails_at_the_end returned",
  ]);
  for (const [name, output] of ends.outputs)
    assert.ok(output.startsWith(`<${name}>`), `${name}: ${output}`);
  assert.equal(ends.outputs.get("test_a_returns"), "<test_a_returns>");
  assert.match(ends.outputs.get("test_a_exits")!, /\(exit code 0\)/);
  assert.match(ends.outputs.get("test_a_is_killed")!, /\(signal SIGKILL\)/);
  assert.match(ends.outputs.get("test_a_hangs")!, /ran longer than 200 ms/);
  assert.ok(ends.noticed.has("test_a_hangs"));
  const broken = [
    /test_a_exits\.ts settled \(exit code 0\).*test_a_reports_in_parts\.ts/,
    /test_a_is_next\.ts settled \(exit code 5\).*test_a_breaks_the_next\.ts/,
    /test_a_hangs\.ts settled \(.*longer than 200 ms\).*test_a_is_next\.ts/,
    /exit code 4.*test_a_fails_at_the_end/,
  ];
  assert.equal(ends.broken.length, broken.length, ends.broken.join("\n"));
  for (const [index, pattern] of broken.entries())
    assert.match(ends.broken[index]!, pattern);

  // Only the ends of a worker lead to a new one.
  assert.deepEqual(
    ends.workers.map(({ signals }) => signals),
    [[], [], [], [], ["SIGKILL"], ["SIGKILL"], []],
  );
  const utils = (name: string): URL =>
    new URL(`../../../../utils/src/internal/${name}`, import.meta.url);
  const folders = new Set<string>();
  for (const {
    request: [command, args, options],
  } of ends.workers) {
    assert.equal(command, process.execPath);
    assert.deepEqual(args, [
      "--require",
      fileURLToPath(utils("installUnitProcessGuard.cjs")),
      "--import",
      new URL("../../../../../config/register-unit-loader.mjs", import.meta.url)
        .href,
      fileURLToPath(utils("unitWorker.ts")),
    ]);
    const { env, stdio, ...rest } = options;
    assert.deepEqual(rest, { cwd: path.join(root, "a"), windowsHide: true });
    const folder = env!.TEMP!;
    assert.deepEqual(env, {
      KEPT: "1",
      TEMP: folder,
      TMP: folder,
      TMPDIR: folder,
      USERPROFILE: folder,
    });
    assert.equal(path.dirname(folder), path.join(root, "0"));
    assert.equal(fs.statSync(folder).isDirectory(), true);
    folders.add(folder);
    const [input, output, error, channel] = stdio as unknown[];
    assert.deepEqual([input, error, channel], ["ignore", output, "pipe"]);
  }
  assert.equal(folders.size, ends.workers.length);

  for (const [streams, code] of [
    [true, "ENOENT"],
    [false, "EMFILE"],
  ] as const) {
    const refused = await run(["test_a"], {}, { refused: { streams } });
    assert.deepEqual(refused.outcomes, ["test_a failed"]);
    assert.ok(refused.outputs.get("test_a")!.includes(`spawn node ${code}`));
  }
  const stillborn = await run(["test_a", "test_a_next"], {
    test_a: (worker) => worker.close(1, null),
  });
  assert.deepEqual(stillborn.outcomes, [
    "test_a failed",
    "test_a_next returned",
  ]);
  assert.deepEqual(stillborn.broken, []);

  const refusal = (
    name: string | undefined,
    deed: string,
  ): UnitWorkerPool.Report => ({
    type: "refused",
    ...(name === undefined
      ? {}
      : { by: { file: path.join(root, "cases", `${name}.ts`), name } }),
    deed,
    stack: `STACK of ${deed}`,
  });
  let struck = 0;
  const deeds = await run(
    [
      "test_a_swallows",
      "test_a_leaves",
      "test_a_is_innocent",
      "test_a_is_struck",
      "test_a_last",
    ],
    {
      test_a_swallows: (worker, name) =>
        worker.report(
          refusal(name, "start git"),
          refusal(name, "start git"),
          refusal(name, "start go"),
          {
            type: "settled",
            results: [
              { name, status: "returned", milliseconds: 1 },
              { name: "test_beside", status: "returned", milliseconds: 1 },
            ],
          },
        ),
      // An interval of the settled case still runs.
      test_a_is_innocent: (worker, name) =>
        worker.report(
          refusal("test_a_leaves", "start git"),
          refusal("test_a_leaves", "start git"),
          refusal(undefined, "start hg"),
          returned(name),
        ),
      // Nobody catches the refusal in a timer the settled case left.
      test_a_is_struck: (worker, name) => {
        if (++struck === 2) return settled(worker, name);
        worker.report(refusal("test_a_leaves", "start svn"));
        worker.close(1, null);
      },
      test_a_last: (worker, name) => {
        settled(worker, name);
        worker.end = () => {
          worker.report(
            refusal(name, "start go"),
            refusal(undefined, "start tsc"),
          );
          worker.close(0, null);
        };
      },
    },
  );
  assert.deepEqual(deeds.outcomes, [
    "test_a_swallows failed",
    "test_beside returned",
    "test_a_leaves returned",
    "test_a_is_innocent returned",
    "test_a_is_struck returned",
    "test_a_last returned",
  ]);
  assert.equal(
    deeds.outputs.get("test_a_swallows"),
    [
      "<test_a_swallows>test_a_swallows tried to start git",
      "STACK of start git",
      "test_a_swallows tried to start go",
      "STACK of start go\n",
    ].join("\n"),
  );
  const told: [message: RegExp, explanation: string][] = [
    [/^test_a_leaves tried to start git after/, "STACK of start git\n"],
    [/outside every known case .* start hg$/, "STACK of start hg\n"],
    [/^test_a_leaves tried to start svn after/, "STACK of start svn\n"],
    [/test_a_is_struck\.ts settled \(exit code 1\)/, "<test_a_is_struck>"],
    [/^test_a_last tried to start go after/, "STACK of start go\n"],
    [/outside every known case .* start tsc$/, "STACK of start tsc\n"],
  ];
  assert.equal(deeds.broken.length, told.length, deeds.broken.join("\n"));
  for (const [index, [message, explanation]] of told.entries()) {
    assert.match(deeds.broken[index]!, message);
    assert.equal(deeds.explanations[index], explanation);
  }
  assert.equal(deeds.workers.length, 2);

  // Neither waits for the limit of a case: one after its refused deed, and one
  // whose thread is blocked by what its last case left.
  const patient = { grace: 200, limit: 60_000 };
  const refusedWait = await run(
    ["test_a"],
    {
      test_a: (worker, name) => {
        worker.report(refusal(name, "start git"));
        void expireTimer(200);
      },
    },
    patient,
  );
  assert.deepEqual(refusedWait.outcomes, ["test_a failed"]);
  assert.deepEqual(refusedWait.workers[0]!.signals, ["SIGKILL"]);
  assert.match(
    refusedWait.outputs.get("test_a")!,
    /tried to start git\nSTACK of start git\n.*ran longer than 200 ms after a refused deed/,
  );
  const stuck = await run(
    ["test_a"],
    {
      test_a: (worker, name) => {
        settled(worker, name);
        worker.end = () => void expireTimer(200);
      },
    },
    patient,
  );
  assert.deepEqual(stuck.outcomes, ["test_a returned"]);
  assert.deepEqual(stuck.workers[0]!.signals, ["SIGKILL"]);
  assert.equal(stuck.broken.length, 1, stuck.broken.join("\n"));
  assert.match(stuck.broken[0]!, /did not end within 200 ms .*test_a\.ts$/);

  const waiting: (() => void)[] = [];
  const meet: Behavior = (worker, name) => {
    waiting.push(() => settled(worker, name));
    if (waiting.length === 2) for (const go of waiting) go();
  };
  const overlap = await run(
    ["test_few_1", "test_many_1", "test_many_2", "test_many_3", "test_many_4"],
    { test_many_1: meet, test_many_2: meet },
    { size: 2 },
  );
  assert.equal(overlap.outcomes.length, 5);
  assert.deepEqual(
    overlap.workers.map(({ request }) => path.basename(String(request[2].cwd))),
    ["many", "many", "few"],
  );
  // No start adds to the folder above the folders in use.
  assert.deepEqual(
    overlap.lanes,
    overlap.workers.map(() => ["0", "1"]),
  );

  const codes: number[] = [];
  const owner = Object.assign(new EventEmitter(), {
    exit: (code: number) => {
      codes.push(code);
      owner.emit("exit", code);
    },
  });
  let hanging = 0;
  const hang: Behavior = () => {
    if (++hanging === 2) setImmediate(() => owner.emit("SIGINT"));
  };
  const interrupted = await run(
    ["test_a", "test_b"],
    { test_a: hang, test_b: hang },
    { size: 2, owner },
  );
  assert.deepEqual(codes, [1]);
  assert.deepEqual(
    interrupted.workers.map(({ signals }) => signals),
    [["SIGKILL"], ["SIGKILL"]],
  );
  assert.deepEqual(owner.eventNames(), []);
}

type Behavior = (worker: FakeWorker, name: string) => void;
type Request = [
  command: string,
  args: string[],
  options: childProcess.SpawnOptions,
];

const returned = (name: string): UnitWorkerPool.Report => ({
  type: "settled",
  results: [{ name, status: "returned", milliseconds: 1 }],
});

const lines = (...reports: UnitWorkerPool.Report[]): string =>
  reports.map((report) => `${JSON.stringify(report)}\n`).join("");

/** A child process as Node shows it, whose worker the case plays. */
class FakeWorker extends EventEmitter {
  public readonly signals: string[] = [];
  public readonly channel: Duplex;
  /** Absent when Node had no descriptor for the streams. */
  public stdio: unknown[] | undefined;
  /** What the worker does once the pool has no file for it. */
  public end: () => void = () => this.close(0, null);
  public behave: Behavior;
  private closed = false;

  public constructor(
    public readonly request: Request,
    behaviors: Record<string, Behavior>,
  ) {
    super();
    const log = (request[2].stdio as unknown[])[1] as number;
    this.behave = (worker, name) => {
      fs.writeSync(log, `<${name}>`);
      const behavior = behaviors[name];
      if (behavior) behavior(worker, name);
      else worker.report(returned(name));
    };
    this.channel = new Duplex({
      read: () => undefined,
      write: (chunk: Buffer, _encoding, done) => {
        const { file } = JSON.parse(String(chunk)) as UnitWorkerPool.ICommand;
        if (file === undefined) this.end();
        else if (!this.closed) this.behave(this, path.basename(file, ".ts"));
        done();
      },
    });
    this.stdio = [null, null, null, this.channel];
  }

  public report(...reports: UnitWorkerPool.Report[]): void {
    this.channel.push(lines(...reports));
  }

  public close(code: number | null, signal: string | null): void {
    if (this.closed) return;
    this.closed = true;
    setImmediate(() => this.emit("close", code, signal));
  }

  public kill(signal: string): boolean {
    this.signals.push(signal);
    this.close(null, signal);
    return true;
  }
}
