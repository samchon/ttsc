import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { MessagePort } from "node:worker_threads";

import { serializeCompilerError } from "../../../../../packages/ttsc/src/internal/serializeCompilerError";
import { AsyncWatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/AsyncWatchTopology";
import type { WatchMembershipAnswer } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchMembershipAnswer";
import type { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import type { WatchTopologyWorkerProtocol } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopologyWorkerProtocol";
import { openWatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/openWatchTopology";
import { passClock } from "../../../../utils/src/internal/passClock";

/**
 * Verifies both ends of the watch's worker channel pass on every option, event,
 * operation and error, and that every way it can end reaches its waiters.
 *
 * An option left behind watches another project, an event left behind loses an
 * edit, and an end nobody hears leaves the watch waiting forever.
 *
 * 1. Open with every option: the worker gets all of them and no callback. Post
 *    each event: the launcher receives it, an error with its message and
 *    cause.
 * 2. Report a build: its start, mode and revision travel with it. Report one list
 *    repeatedly: it is sent once, and again only after a refused message or
 *    another list (samchon/ttsc#2840). Tell of a file restored just after the
 *    build ended, and of one restored long after: only the first asks for one
 *    more build. Tell of files on a server whose clock is behind or ahead: only
 *    one that was seen before the build, or that both clocks put long after it,
 *    asks for none (samchon/ttsc#3824). A build that may only repeat a result
 *    keeps the start of the one that read (samchon/ttsc#2924).
 * 3. End the worker in each way: refuse a message, refuse the close, exit with an
 *    error after the close, and exit under an open request. Answer a question
 *    of a worker that is closing: nothing is sent. End the watch after idle
 *    replies but before a host answers a rewrite question (#3115). Refuse
 *    either kind of worker answer while two idle requests wait (#3129).
 * 4. At the far end, tell of a rewritten file with one time and with two: both
 *    times are sent. Tell the same of a changed input, and of one without a
 *    time, which sends none (samchon/ttsc#3903). Move the revision by a config,
 *    an invalidation and a moved topology but by no plain edit, each time with
 *    a new time. Close there under an open barrier: a later request is refused,
 *    and the port stays until the barrier is answered.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual client and the actual worker entry run against recorded endpoints; the posted messages, callbacks and settled promises are observed.
 * @evidence contracts/testing.md#independent-expectations Options, events, exit codes and times are authored literals, and each expected message restates them.
 * @evidence contracts/testing.md#distinguishing-cases An edit just after a build and one long after, an accepted and a refused close, a clean and a failing exit, and changes that do and do not move the membership.
 * @evidence contracts/testing.md#execution-ownership One in-process unit; no thread, compiler, watcher or timer starts.
 */
export async function test_watch_topology_worker_carries_everything_until_it_ends(): Promise<void> {
  // 1. Everything crosses.
  const options: Required<ConstructorParameters<typeof WatchTopology>[0]> = {
    binary: "/bin/tsc",
    cacheDir: "/cache",
    compilerArgsCwd: "/args",
    compilerProjectSelections: [{ passthroughIndex: 0, value: "a.json" }],
    cwd: "/project",
    emit: false,
    env: { MODE: "watch" },
    files: ["main.ts"],
    outDir: "dist",
    passthrough: ["--strict"],
    pinCompilerProject: true,
    projectRoot: "/project",
    tsconfig: "tsconfig.json",
  };
  const heard: unknown[][] = [];
  const errors: unknown[] = [];
  const note =
    (name: string) =>
    (...args: unknown[]): void => {
      heard.push([name, ...args]);
    };
  const watch = open(
    {
      onDebug: note("debug"),
      onError: (location, error) => {
        heard.push(["error", location]);
        errors.push(error);
      },
      onInputChange: note("input"),
      onProjectInputWatchRoots: note("roots"),
      onProjectInputWatchUnavailable: note("unavailable"),
      onTopologyChange: note("topology"),
    },
    { ...options, onBuild: () => undefined } as typeof options,
  );
  assert.deepEqual(watch.worker.options, { ...options, reportRoots: true });
  const edit = { kind: "compiler", path: "/project/main.ts" } as const;
  for (const event of [
    { change: edit, event: "input", membershipRevision: 2 },
    { event: "topology", membershipRevision: 3 },
    { event: "debug", text: "why" },
    { event: "roots", roots: ["/a"] },
    { event: "unavailable", roots: ["/b"] },
    {
      error: serializeCompilerError(
        new Error("listing failed", { cause: new Error("tsc missing") }),
      ),
      event: "error",
      location: "tsconfig.json",
    },
  ] satisfies WatchTopologyWorkerProtocol.Reply[])
    watch.worker.emit("message", event);
  assert.deepEqual(heard.splice(0), [
    ["input", edit],
    ["topology"],
    ["debug", "why"],
    ["roots", ["/a"]],
    ["unavailable", ["/b"]],
    ["error", "tsconfig.json"],
  ]);
  assert.equal(watch.topology.membershipRevision, 3);
  const [reported] = errors as [Error];
  assert.ok(reported instanceof Error, "an error arrives as an Error");
  assert.equal(reported.message, "listing failed");
  assert.equal((reported.cause as Error).message, "tsc missing");

  // 2. A build's report, and what was restored around its end.
  const before = Date.now();
  assert.equal(watch.topology.beginBuild(), 3);
  const after = Date.now();
  const refreshed = watch.topology.refresh(true, ["a.ts"], 3, "reportFollows");
  const { startedAt, ...report } = watch.worker.posted.at(-1) as unknown as {
    startedAt: number;
  };
  assert.deepEqual(report, {
    expectedMembershipRevision: 3,
    id: 1,
    method: "refresh",
    mode: "reportFollows",
    notify: true,
    programFiles: ["a.ts"],
  });
  assert.ok(startedAt >= before && startedAt <= after);
  watch.worker.emit("message", {
    error: serializeCompilerError(new Error("refresh failed")),
    id: 1,
    ok: false,
  } satisfies WatchTopologyWorkerProtocol.Reply);
  await assert.rejects(refreshed, (error: unknown) => {
    assert.ok(error instanceof Error, "a rejection is an Error");
    assert.equal(error.message, "refresh failed");
    return true;
  });
  // The worker keeps the list it received last, and only that one.
  const held = ["a.ts", "b.ts"];
  watch.worker.refusal = new Error("cannot be cloned");
  await assert.rejects(watch.topology.refresh(true, held), /cannot be cloned/);
  watch.worker.refusal = undefined;
  watch.worker.posted.length = 0;
  for (const files of [held, held, undefined, held, [...held], held]) {
    const applied = watch.topology.refresh(true, files);
    watch.worker.accept();
    await applied;
  }
  assert.deepEqual(
    watch.worker.posted.map(
      (request) => request.method === "refresh" && request.programFiles,
    ),
    [held, "unchanged", undefined, "unchanged", held, held],
  );
  watch.topology.endBuild();
  const ended = Date.now();
  for (const [name, changedAt, seenAt] of [
    ["late.ts", ended + 60_000, undefined],
    ["soon.ts", ended + 100, undefined],
    ["behind.ts", startedAt - 10_000, ended + 100],
    ["ahead.ts", ended + 60_000, ended + 100],
    ["known.ts", ended + 100, startedAt - 10_000],
    ["later.ts", ended + 60_000, ended + 70_000],
  ] as const)
    watch.worker.emit("message", {
      change: { kind: "compiler", path: name },
      changedAt,
      event: "rewrite",
      ...(seenAt === undefined ? {} : { seenAt }),
    } satisfies WatchTopologyWorkerProtocol.Reply);
  assert.deepEqual(
    heard.splice(0),
    ["soon.ts", "behind.ts", "ahead.ts"].map((path) => [
      "input",
      { kind: "compiler", path },
    ]),
  );
  // A build that may only repeat a result is no read. A file time can lag the
  // clock by 100 ms, so this one can lie after the last read. A time of whole
  // seconds is taken for a coarser one, which this fraction rules out.
  const restored = startedAt - 99.5;
  passClock(ended);
  for (const [name, mayRepeat, requests] of [
    ["repeated.ts", true, 1],
    ["read.ts", false, 0],
  ] as const) {
    watch.topology.beginBuild(mayRepeat);
    const told = watch.topology.refresh(true, ["a.ts"]);
    const request = watch.worker.posted.at(-1);
    watch.worker.accept();
    await told;
    assert.ok(request?.method === "refresh");
    assert.equal(request.startedAt === startedAt, mayRepeat, name);
    watch.worker.emit("message", {
      change: { kind: "compiler", path: name },
      changedAt: restored,
      event: "rewrite",
    } satisfies WatchTopologyWorkerProtocol.Reply);
    assert.equal(heard.splice(0).length, requests, name);
  }

  // 3. Every end. A refused message leaves nothing behind that a clean close
  // would then miss.
  watch.worker.refusal = new Error("cannot be cloned");
  await assert.rejects(watch.topology.refresh(false), /cannot be cloned/);
  watch.worker.refusal = undefined;
  const closed = watch.topology.close();
  assert.equal(watch.topology.close(), closed, "one close is shared");
  await assert.rejects(watch.topology.whenIdle(), /is closing/);
  watch.worker.accept();
  watch.worker.emit("exit", 0);
  await closed;
  assert.deepEqual(watch.failures, []);

  const unsent = open();
  unsent.worker.refusal = new Error("cannot be cloned");
  await assert.rejects(unsent.topology.close(), /cannot be cloned/);
  const refused = open();
  const refusal = assert.rejects(refused.topology.close(), /still open/);
  refused.worker.emit("message", {
    error: serializeCompilerError(new Error("still open")),
    id: 1,
    ok: false,
  } satisfies WatchTopologyWorkerProtocol.Reply);
  await refusal;
  for (const { failures, worker } of [unsent, refused]) {
    assert.equal(worker.terminated, 1, "the thread is ended by force");
    assert.deepEqual(failures, [], "and its caller hears it from the close");
  }

  const crashed = open();
  const crash = assert.rejects(crashed.topology.close(), /with code 3/);
  crashed.worker.accept();
  crashed.worker.emit("exit", 3);
  await crash;
  assert.equal(crashed.failures.length, 1);

  const gone = open();
  const unanswered = assert.rejects(gone.topology.whenIdle(), /with code 0/);
  gone.worker.emit("exit", 0);
  await unanswered;
  await assert.rejects(gone.topology.refresh(false), /with code 0/);
  await assert.rejects(gone.topology.close(), /with code 0/);
  assert.equal(gone.failures.length, 1, "one end is told once");

  for (const end of ["close", "failure", "answer"] as const) {
    const reply = Promise.withResolvers<WatchMembershipAnswer>();
    let edits = 0;
    let questions = 0;
    const client = open({
      onInputChange: () => ++edits,
      onRepeatedRewrite: () => {
        ++questions;
        return reply.promise;
      },
    });
    client.topology.beginBuild();
    for (let i = 0; i < 2; ++i)
      client.worker.emit("message", {
        change: { kind: "compiler", path: "again.ts" },
        changedAt: Number.MAX_SAFE_INTEGER,
        event: "rewrite",
      } satisfies WatchTopologyWorkerProtocol.Reply);
    assert.equal(questions, 1);
    const outcomes: unknown[] = [];
    const wait = () => {
      const idle = client.topology.whenIdle().then(
        () => outcomes.push("idle"),
        (error: unknown) => outcomes.push(error),
      );
      client.worker.accept();
      return idle;
    };
    const waits = [wait(), wait()];
    await turn();
    assert.deepEqual(outcomes, []);
    const failure = new Error("worker lost during rewrite");
    if (end === "failure") {
      client.worker.emit("error", failure);
      client.worker.emit("exit", 1);
    } else if (end === "close") {
      const stopping = client.topology.close();
      client.worker.accept();
      client.worker.emit("exit", 0);
      await stopping;
    }
    await turn();
    const beforeAnswer = outcomes.slice();
    reply.resolve("moved");
    await Promise.all(waits);
    await turn();
    assert.equal(
      beforeAnswer.length,
      end === "answer" ? 0 : 2,
      "idle still waiting for a retired rewrite",
    );
    if (end === "failure") {
      for (const error of beforeAnswer) assert.equal(error, failure);
    } else if (end === "close") {
      for (const error of beforeAnswer) assert.match(String(error), /closing/);
    } else {
      assert.deepEqual(outcomes, ["idle", "idle"]);
      const stopping = client.topology.close();
      client.worker.accept();
      client.worker.emit("exit", 0);
      await stopping;
    }
    assert.equal(edits, end === "answer" ? 2 : 1);
  }

  const early = open();
  const waiting = assert.rejects(early.topology.whenIdle(), /with code 0/);
  const cut = assert.rejects(early.topology.close(), /with code 0/);
  early.worker.accept();
  early.worker.emit("exit", 0);
  await Promise.all([waiting, cut]);

  const answer = Promise.withResolvers<WatchMembershipAnswer>();
  const asked = open({ onMembershipCandidates: () => answer.promise });
  asked.worker.emit("message", {
    event: "candidates",
    paths: ["/project/new.ts"],
    question: 1,
  } satisfies WatchTopologyWorkerProtocol.Reply);
  const left = asked.topology.close();
  answer.resolve("moved");
  await turn();
  assert.deepEqual(
    asked.worker.posted.map(({ method }) => method),
    ["close"],
  );
  asked.worker.accept();
  asked.worker.emit("exit", 0);
  await left;

  // 4. Only a subscriber pays to collect the roots. A failed registration
  // must still reach a client that never requested root reports (#3119).
  const quiet = new FakePort();
  let quietCloses = 0;
  openWatchTopology(
    asked.worker.options,
    quiet as unknown as MessagePort,
    (_selected, callbacks) => {
      assert.equal(
        callbacks.onProjectInputWatchRoots,
        undefined,
        "worker subscribed to roots without a listener",
      );
      callbacks.onProjectInputWatchUnavailable!(["/missing"]);
      return {
        close: () => {
          ++quietCloses;
        },
      } as WatchTopology;
    },
  );
  assert.deepEqual(quiet.posted, [
    { event: "unavailable", roots: ["/missing"] },
  ]);
  quiet.emit("message", { id: 1, method: "close" });
  await turn();
  assert.equal(quiet.closed, 1);
  quiet.emit("close");
  assert.equal(quietCloses, 1);

  // The far end counts what can move the membership.
  const port = new FakePort();
  const applied: (number | undefined)[] = [];
  const barrier = Promise.withResolvers<void>();
  let topologyCloses = 0;
  let tell!: ConstructorParameters<typeof WatchTopology>[1];
  openWatchTopology(
    watch.worker.options,
    port as unknown as MessagePort,
    (selected, callbacks) => {
      assert.equal(selected, watch.worker.options);
      tell = callbacks;
      return {
        close: () => ++topologyCloses,
        refresh: (_notify: boolean, _files: unknown, _mode: unknown, since) =>
          applied.push(since),
        whenIdle: () => barrier.promise,
      } as Pick<
        WatchTopology,
        "close" | "refresh" | "whenIdle"
      > as WatchTopology;
    },
  );
  tell.onProjectInputWatchRoots!(["/a", "/b"]);
  tell.onRewrite!(edit, 5);
  tell.onRewrite!(edit, 5, 9);
  tell.onInputChange(edit);
  tell.onInputChange(edit, 5);
  tell.onInputChange(edit, 5, 9);
  assert.deepEqual(port.posted, [
    { event: "roots", roots: ["/a", "/b"] },
    { change: edit, changedAt: 5, event: "rewrite" },
    { change: edit, changedAt: 5, event: "rewrite", seenAt: 9 },
    ...[{}, { changedAt: 5 }, { changedAt: 5, seenAt: 9 }].map((times) => ({
      ...times,
      change: edit,
      event: "input",
      membershipRevision: 0,
    })),
  ]);
  let id = 0;
  const readSince = async (revision: number): Promise<number> => {
    port.emit("message", {
      expectedMembershipRevision: revision,
      id: ++id,
      method: "refresh",
      notify: true,
      programFiles: [],
    } satisfies WatchTopologyWorkerProtocol.Request);
    await turn();
    const [since, ...rest] = applied.splice(0);
    assert.deepEqual(rest, []);
    assert.ok(since !== undefined, `revision ${revision} is the current one`);
    return since;
  };
  // A peer that cannot send close can still disconnect while an idle
  // request waits. Its sibling keeps answering (#3124).
  const lost = new FakePort();
  const pending = Promise.withResolvers<void>();
  let retired = 0;
  openWatchTopology(
    asked.worker.options,
    lost as unknown as MessagePort,
    () =>
      ({
        close: () => {
          ++retired;
          pending.resolve();
        },
        whenIdle: () => pending.promise,
      }) as WatchTopology,
  );
  lost.emit("message", { id: 1, method: "whenIdle" });
  lost.emit("close");
  assert.equal(retired, 1, "disconnected topology retained its watches");
  await turn();
  assert.deepEqual(lost.posted, []);
  assert.equal(topologyCloses, 0);
  let last = await readSince(0);
  for (const [revision, move] of [
    [1, () => tell.onInputChange({ kind: "config" })],
    [2, () => tell.onInputChange({ invalidate: true, kind: "compiler" })],
    [3, () => tell.onTopologyChange()],
  ] as const) {
    tell.onInputChange(edit);
    assert.equal(await readSince(revision - 1), last, "an edit moves nothing");
    passClock(last);
    const moved = Date.now();
    port.posted.length = 0;
    move();
    assert.equal(
      (port.posted[0] as { membershipRevision?: number }).membershipRevision,
      revision,
    );
    last = await readSince(revision);
    assert.ok(last >= moved, "a build since then began after it");
  }

  // The far end closes behind its open barriers.
  port.posted.length = 0;
  for (const [request, method] of [
    [101, "whenIdle"],
    [102, "close"],
    [103, "whenIdle"],
  ] as const)
    port.emit("message", { id: request, method });
  await turn();
  assert.equal(topologyCloses, 1);
  assert.deepEqual(answers(port), [
    [102, true],
    [103, false],
  ]);
  assert.equal(port.closed, 0, "a barrier still waits for its answer");
  barrier.resolve();
  await turn();
  assert.deepEqual(answers(port), [
    [101, true],
    [102, true],
    [103, false],
  ]);
  assert.equal(port.closed, 1);

  // Without a delivered answer the worker cannot complete either barrier.
  for (const question of [
    { event: "candidates", paths: ["new.ts"], question: 7 },
    { event: "lookups", question: 8 },
  ] satisfies WatchTopologyWorkerProtocol.Reply[]) {
    for (const refusal of ["post", "reply"]) {
      const client = open();
      const reason = new Error(`${question.event} refused at ${refusal}`);
      const outcomes: unknown[] = [];
      const waits = [1, 2].map(() =>
        client.topology.whenIdle().then(
          () => outcomes.push("idle"),
          (error: unknown) => outcomes.push(error),
        ),
      );
      if (refusal === "post") client.worker.refusal = reason;
      client.worker.emit("message", question);
      await turn();
      if (refusal === "reply") {
        const request = client.worker.posted.at(-1)!;
        assert.equal(
          request.method,
          question.event === "lookups" ? "answerLookups" : "answerCandidates",
        );
        client.worker.emit("message", {
          error: serializeCompilerError(reason),
          id: request.id,
          ok: false,
        } satisfies WatchTopologyWorkerProtocol.Reply);
        await turn();
      }
      assert.equal(outcomes.length, 2, "undelivered answer stranded idle");
      await Promise.all(waits);
      const [failure] = client.failures;
      assert.ok(failure instanceof Error);
      assert.equal(failure.message, reason.message);
      for (const error of outcomes) assert.equal(error, failure);
      client.worker.refusal = undefined;
      const same = (error: unknown) => error === failure;
      await assert.rejects(client.topology.refresh(false), same);
      await assert.rejects(client.topology.close(), same);
      assert.equal(client.worker.terminated, 1);
      assert.equal(client.failures.length, 1);
    }
  }
}

/** A client of a recorded worker. */
function open(
  callbacks: Partial<WatchTopologyWorkerProtocol.Callbacks> = {},
  options: WatchTopologyWorkerProtocol.Options = { cwd: "/", files: [] },
) {
  const failures: unknown[] = [];
  let worker!: FakeWorker;
  const topology = new AsyncWatchTopology(
    options,
    {
      onError: (_location, error) => {
        throw error;
      },
      onFailure: (error) => failures.push(error),
      onInputChange: () => assert.fail("nothing changed"),
      onTopologyChange: () => assert.fail("nothing changed"),
      ...callbacks,
    },
    (selected) =>
      (worker = new FakeWorker(
        selected,
      )) as unknown as WatchTopologyWorkerProtocol.Endpoint,
  );
  return { failures, topology, worker };
}

function answers(port: FakePort): [number, boolean][] {
  return port.posted
    .map((reply): [number, boolean] => {
      assert.ok("id" in reply);
      return [reply.id, reply.ok];
    })
    .sort(([left], [right]) => left - right);
}

function turn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** A worker that records its requests and replays authored replies. */
class FakeWorker extends EventEmitter {
  public readonly posted: WatchTopologyWorkerProtocol.Request[] = [];
  public refusal: Error | undefined;
  public terminated = 0;

  public constructor(
    public readonly options: WatchTopologyWorkerProtocol.Options,
  ) {
    super();
  }

  /** Answer the last request with success. */
  public accept(): void {
    this.emit("message", {
      id: this.posted.at(-1)!.id,
      ok: true,
    } satisfies WatchTopologyWorkerProtocol.Reply);
  }

  public postMessage(request: WatchTopologyWorkerProtocol.Request): void {
    if (this.refusal !== undefined) throw this.refusal;
    this.posted.push(request);
  }

  public async terminate(): Promise<number> {
    ++this.terminated;
    this.emit("exit", 1);
    return 1;
  }
}

/** The worker's end of a channel. */
class FakePort extends EventEmitter {
  public closed = 0;
  public readonly posted: WatchTopologyWorkerProtocol.Reply[] = [];

  public close(): void {
    ++this.closed;
  }

  public postMessage(reply: WatchTopologyWorkerProtocol.Reply): void {
    this.posted.push(reply);
  }
}
