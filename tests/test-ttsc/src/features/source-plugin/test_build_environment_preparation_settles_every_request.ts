import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { setImmediate as turn } from "node:timers/promises";
import type { Worker } from "node:worker_threads";

import { PluginBuildEnvironmentReadings } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentReadings";
import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";

/**
 * Verifies a bundler's request for the build environment ends with its own
 * answer, whatever becomes of the worker that reads it.
 *
 * One worker serves every request in turn. A request lost with a dead worker
 * holds a bundler's transform for good, and an answer read before an edit would
 * prove a transform that the edit has ended.
 *
 * 1. Ask for one directory by two spellings, again, and afresh.
 * 2. Let a queue of requests meet a failed reading, a failed worker, one that
 *    ends, one that takes no message and one that cannot start.
 * 3. Change a variable in either caller of a shared request and move a witnessed
 *    file. End the worker between two requests.
 * 4. Prove two directories by one check of the file they share. Answer with an
 *    executable, for a scope that is not the working directory of the process:
 *    assert that the clock probe goes into the scope's installation. Fail a
 *    refresh, then let a synchronous refresh overtake an older worker request.
 *    Keep a large batch current across changes to other callers' variables.
 *    Check that unproved dispatches cannot displace a reusable reading.
 *
 * @evidence contracts/testing.md#behavioral-verification The production queue, sharing and publication run with an authored worker and synchronous Go answers.
 * @evidence contracts/testing.md#independent-expectations Worker answers are literals. The distinct synchronous result must survive a late reply. Counts follow from the requests and worker exits.
 * @evidence contracts/testing.md#distinguishing-cases A reading that fails keeps its worker and every other failure replaces it. A synchronous refresh supersedes a pending reading. A full cache of new variable sets displaces prior readings only when dispatch is proved.
 * @evidence contracts/testing.md#execution-ownership One unit with its own folder; no thread and no process starts.
 */
export async function test_build_environment_preparation_settles_every_request(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-environment-preparation-"),
  );
  const tool = path.join(root, "go");
  fs.writeFileSync(tool, "go");
  const env: NodeJS.ProcessEnv = { GOFLAGS: "-tags=one" };
  const scope = { cwd: () => root, env };
  const at = (name: string): string => path.join(root, name);

  const workers: AuthoredWorker[] = [];
  let starts = (): void => {};
  // Without a system temporary directory the installation holds the probe.
  let probes = 0;
  const clock = (cwd: string) => {
    ++probes;
    const tick = PluginContentIdentities.temporaryReference(cwd, new Map(), []);
    return tick.references;
  };
  const prepare = (
    directory: string,
    refresh?: boolean,
    projectRoot?: string,
    caller = scope,
  ): Promise<string> =>
    PluginBuildEnvironmentReadings.prepare(
      directory,
      refresh,
      projectRoot,
      caller,
      () => {
        starts();
        workers.push(new AuthoredWorker());
        return workers.at(-1) as unknown as Worker;
      },
      clock,
    );
  const { cached, cachedAll } = PluginBuildEnvironmentReadings;
  const witness = (): PluginBuildEnvironmentWitness.Record => {
    const record: PluginBuildEnvironmentWitness.Record = new Map();
    PluginBuildEnvironmentWitness.add(record, tool);
    return record;
  };
  const answer = (worker: AuthoredWorker, environment: string): void => {
    worker.emit("message", { environment, witness: witness() });
  };

  // 1. One question for equal requests, and none while its answer holds.
  const shared = [prepare("plugin", false, "project"), prepare(at("plugin"))];
  await turn();
  const first = workers[0]!;
  assert.deepEqual(
    first.questions.map((question) => ({
      ...question,
      env: { ...question.env },
    })),
    [
      {
        directory: at("plugin"),
        env,
        projectRoot: at("project"),
        batchFlags: null,
      },
    ],
  );
  assert.equal(first.referenced, true, "a question keeps the process alive");
  answer(first, "one");
  assert.deepEqual(await Promise.all(shared), ["one", "one"]);
  assert.equal(first.referenced, false, "an idle worker does not");
  assert.equal(await prepare("plugin"), "one");
  assert.equal(first.questions.length, 1);
  const fresh = prepare("plugin", true);
  await turn();
  assert.equal(first.questions.length, 2);
  answer(first, "two");
  assert.equal(await fresh, "two");
  assert.equal(cached("plugin", scope), "two");
  assert.deepEqual(
    ["message", "error", "exit"].map((event) => first.listenerCount(event)),
    [0, 1, 1],
    "a settled request listens no longer",
  );

  // 2. Each request of a queue is asked after the one before it has ended.
  const thrown = { message: "go is missing" };
  const missing = new Error("no worker");
  const queue = [
    assert.rejects(prepare("reading"), (error) => error === thrown),
    assert.rejects(prepare("failing"), /worker failed/),
    assert.rejects(prepare("ending"), /exited with code 3 before answering/),
    assert.rejects(prepare("refusing"), /cannot be cloned/),
    assert.rejects(prepare("starting"), (error) => error === missing),
    prepare("last"),
  ];
  await turn();
  assert.equal(first.questions.length, 3, "one question at a time");
  first.emit("message", { thrown });
  await turn();
  assert.equal(first.questions.length, 4, "the worker outlives a reading");
  first.emit("error", new Error("worker failed"));
  first.emit("exit", 1);
  await turn();
  assert.deepEqual([first.terminated, workers.length], [true, 2]);
  const second = workers[1]!;
  assert.equal(second.questions.length, 1);
  // The third worker takes no message, and the fourth cannot start.
  AuthoredWorker.refuses = true;
  second.emit("exit", 3);
  starts = () => {
    if (workers.length !== 3) return;
    starts = () => {};
    AuthoredWorker.refuses = false;
    throw missing;
  };
  await turn();
  assert.deepEqual([workers.length, workers[2]!.terminated], [4, true]);
  const last = workers[3]!;
  assert.deepEqual(
    last.questions.map(({ directory }) => directory),
    [at("last")],
  );
  answer(last, "last");
  await Promise.all(queue);
  assert.equal(await queue.at(-1), "last");

  // 3. An answer of an earlier state is not published.
  for (const [name, change] of [
    ["variable", () => (env.GOFLAGS = "-tags=two")],
    ["file", () => fs.writeFileSync(tool, "another go")],
  ] as const) {
    const moved = assert.rejects(prepare(name), /could not be qualified/, name);
    await turn();
    const read = witness();
    change();
    last.emit("message", { environment: name, witness: read });
    await moved;
    assert.equal(cached(name, scope), undefined, name);
    const again = prepare(name);
    await turn();
    answer(last, name);
    assert.equal(await again, name, "a refused request can be repeated");
  }

  // Two equal snapshots can come from independently mutable callers (#3095).
  for (const moved of [1, 0] as const) {
    const name = `shared-${moved}`;
    const callers = [0, 1].map(() => ({ ...scope, env: { ...env } }));
    const previous = last.questions.length;
    const replies = Promise.allSettled(
      callers.map((caller) => prepare(name, true, undefined, caller)),
    );
    await turn();
    assert.equal(last.questions.length, previous + 1);
    callers[moved]!.env.GOFLAGS = "-tags=changed";
    answer(last, name);
    const results = await replies;
    const changed = results[moved]!;
    assert.equal(changed.status, "rejected", "changed caller accepted");
    assert.match(String(changed.reason), /could not be qualified/);
    assert.deepEqual(results[1 - moved], { status: "fulfilled", value: name });
    assert.equal(cached(name, callers[moved]), undefined);
    assert.equal(cached(name, callers[1 - moved]), name);
    const next = prepare(name, false, undefined, callers[moved]);
    await turn();
    assert.equal(last.questions.length, previous + 2);
    answer(last, "changed");
    assert.equal(await next, "changed");
  }

  // Nobody waits for an idle worker that ends.
  last.emit("error", new Error("idle"));
  last.emit("exit", 1);
  const revived = prepare("revived");
  await turn();
  assert.equal(workers.length, 5);
  answer(workers[4]!, "revived");
  assert.equal(await revived, "revived");

  // 4. One observation of the shared file proves both.
  const names = ["file", "revived", "absent", "file"];
  const start = PluginBuildEnvironmentWitness.observations();
  assert.deepEqual(
    [...cachedAll(names, scope)],
    [
      ["file", "file"],
      ["revived", "revived"],
      ["absent", undefined],
    ],
  );
  assert.equal(PluginBuildEnvironmentWitness.observations() - start, 1);

  // The clock is read in the installation of the scope.
  const clocks = at("node_modules/.cache/ttsc/temp");
  fs.mkdirSync(at("node_modules"));
  const clocked = prepare("clocked");
  await turn();
  const executable = witness();
  PluginBuildEnvironmentWitness.executableDigest(tool, executable);
  workers[4]!.emit("message", { environment: "clocked", witness: executable });
  assert.equal(await clocked, "clocked");
  assert.equal(fs.existsSync(clocks), true);

  // One initial reading and one publication check on a miss (#3096).
  let snapshots = 0;
  const counted = {
    ...scope,
    env: {
      get GOFLAGS() {
        snapshots++;
        return "-tags=counted";
      },
    },
  };
  const pending = prepare("counted", false, undefined, counted);
  await turn();
  const beforeReply = snapshots;
  answer(workers[4]!, "counted");
  assert.equal(await pending, "counted");
  assert.equal(beforeReply, 1, "repeated worker snapshot");
  assert.equal(snapshots, 2, "publication must recheck variables");
  snapshots = 0;
  assert.equal(await prepare("counted", false, undefined, counted), "counted");
  assert.equal(snapshots, 1, "worker cache hit");
  snapshots = 0;
  const batch = cachedAll(["counted", "absent"], counted);
  assert.equal(batch.get("counted"), "counted");
  assert.equal(snapshots, 1, "batch lookup");

  // A failed refresh leaves no old answer for cache-only proof (#3102).
  const active = workers[4]!;
  const requests = Promise.allSettled([
    prepare("counted", true, undefined, counted),
    prepare("counted", false, undefined, counted),
  ]);
  await turn();
  const during = cached("counted", counted);
  const duringBatch = cachedAll(["counted"], counted).get("counted");
  const failure = new Error("refresh failed");
  active.emit("message", { thrown: failure });
  const replies = await requests;
  const after = cached("counted", counted);
  assert.equal(cached("revived", scope), "revived");

  const go = new AuthoredGoTool(at("sdk"));
  const caller = {
    ...scope,
    env: {
      GOENV: at("settings"),
      GOTOOLCHAIN: "local",
      TTSC_GO_BINARY: go.binary,
    },
  };
  const dir = at("overtaken");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "go.mod"), "module example.com/p\n");
  const older = Promise.allSettled([prepare(dir, true, undefined, caller)]);
  await turn();
  const current = go.run(() =>
    PluginBuildEnvironmentReadings.read(dir, true, undefined, caller, clock),
  );
  answer(active, "obsolete");
  const [late] = await older;
  assert.deepEqual(
    [during, duringBatch, after, late.status, cached(dir, caller)],
    [undefined, undefined, undefined, "rejected", current],
    "refresh left an obsolete reading eligible",
  );
  assert.deepEqual(replies, [
    { status: "rejected", reason: failure },
    { status: "rejected", reason: failure },
  ]);

  // A single environment can cover more than 64 directories (#3105).
  const load = async (name: string, owner: typeof scope, value: string) => {
    const result = prepare(name, false, undefined, owner);
    await turn();
    answer(active, value);
    assert.equal(await result, value);
  };
  const batchNames = Array.from({ length: 65 }, (_, i) => `plugin-${i}`);
  for (const name of batchNames) await load(name, scope, name);
  const variant = (i: number) => ({
    ...scope,
    env: { GOFLAGS: `-tags=variant${i}` },
  });
  for (let i = 0; i < 64; i++) {
    await load("changing", variant(i), String(i));
    assert.equal(cached("plugin-0", scope), "plugin-0");
  }
  assert.deepEqual([...cachedAll(batchNames, scope).values()], batchNames);
  assert.equal(cached("changing", variant(63)), "63");
  assert.equal(
    cached("changing", variant(0)),
    undefined,
    "retained a retired environment",
  );
  await load("changing", variant(0), "fresh");
  assert.equal(cached("changing", variant(0)), "fresh");
  fs.writeFileSync(tool, "replaced after retirement");
  assert.equal(cached("changing", variant(0)), undefined);

  // Ask for another 64 variable sets, this time without proof of dispatch.
  await load("stable", scope, "stable");
  const before = probes;
  for (let i = 0; i < 64; i++) {
    const owner = variant(64 + i);
    const result = prepare("changing", false, undefined, owner);
    await turn();
    const record = witness();
    if (i === 0) PluginBuildEnvironmentWitness.executableDigest(tool, record);
    PluginBuildEnvironmentWitness.requireToolchainProbe(record);
    active.emit("message", { environment: String(i), witness: record });
    assert.equal(await result, String(i));
    assert.equal(cached("changing", owner), undefined);
  }
  active.emit("exit", 0);
  assert.equal(
    cached("stable", scope),
    "stable",
    "unproved toolchains displaced a reusable environment",
  );
  assert.equal(probes, before, "unproved dispatch requested a clock probe");
}

/** The side of a worker its owner sees. */
class AuthoredWorker extends EventEmitter {
  /** Whether the next question is one the thread boundary refuses. */
  public static refuses: boolean = false;

  public readonly questions: AuthoredWorker.IQuestion[] = [];
  public referenced: boolean = true;
  public terminated: boolean = false;

  public postMessage(question: AuthoredWorker.IQuestion): void {
    if (AuthoredWorker.refuses) throw new Error("it cannot be cloned");
    this.questions.push(question);
  }

  public ref(): void {
    this.referenced = true;
  }

  public unref(): void {
    this.referenced = false;
  }

  public terminate(): Promise<number> {
    this.terminated = true;
    return Promise.resolve(1);
  }
}
namespace AuthoredWorker {
  export interface IQuestion {
    directory: string;
    env: NodeJS.ProcessEnv;
    projectRoot?: string;
    batchFlags: string | null;
  }
}
