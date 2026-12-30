import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import { CallbackScope } from "../../../../../packages/ttsc/src/system/process/CallbackScope";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { expireAllTimers } from "../../../../utils/src/internal/expireAllTimers";
import { expireTimer } from "../../../../utils/src/internal/expireTimer";

/**
 * Verifies whatever an owner runs later fails to its receiver, once and with
 * its place, and that nothing runs after the owner closed.
 *
 * Node ends the process for a throw in a timer or a listener. An owner that
 * catches some of them and forgets one ends a watch or an editor for a lookup
 * that failed.
 *
 * 1. For each way to run later, let the callback throw, reject and succeed. Each
 *    failure is told once. A repeated timer and a listener go on after it.
 * 2. For each way, withdraw one callback and close the scope over another. Neither
 *    runs, both leave the clock or the emitter, and a closed scope starts
 *    nothing.
 * 3. Fail in a call within a call, in a followed promise, and with a value that is
 *    no error. Let the receiver throw: its error leaves the callback, and the
 *    receiver is not asked about it.
 * 4. Let an emitter tell an error after its owner left it: nothing is thrown.
 * 5. Use the timers of Node: a microtask comes before the next check phase, and
 *    `close` leaves no period behind.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual CallbackScope runs callbacks over a recorded clock, a real emitter and, in the last step, the timers of Node. The case observes the receiver, the runs and what is still held.
 * @evidence contracts/testing.md#independent-expectations The case creates each error, names each place and decides when each callback is due, so it knows the one report of each.
 * @evidence contracts/testing.md#distinguishing-cases Every way to run later takes the same rows. A scope that forgets one guard throws there, one that guards twice tells an inner failure again, and one that only ignores late callbacks keeps its timer or listener.
 * @evidence contracts/testing.md#execution-ownership A source unit without files. It ends every period itself and starts no process.
 */
export async function test_callback_scope_tells_each_failure_once_until_it_closes(): Promise<void> {
  const failures = new TestFailureLedger();
  for (const way of WAYS) {
    await failures.rowAsync(`${way} fails`, () => fails(way));
    failures.row(`${way} is withdrawn`, () => stops(way, "withdrawn"));
    failures.row(`${way} ends with its scope`, () => stops(way, "closed"));
  }
  await failures.rowAsync("who is told", tells);
  failures.row("a receiver that throws", escapes);
  failures.row("an error after its owner left", leaves);
  await failures.rowAsync("the timers of Node", runsOnNode);
  failures.throwIfFailed("a callback did not end at its scope");
}

const WAYS = ["soon", "microtask", "later", "every", "listen"] as const;
type Way = (typeof WAYS)[number];

/** A scope whose callbacks are due when the case says so. */
function open() {
  const told: [unknown, string][] = [];
  const held = new Set<{ keep?: boolean; run: () => void }>();
  /** Everything that was ever started, also what is no longer held. */
  const started: (() => void)[] = [];
  const hold = (run: () => void, keep?: boolean): (() => void) => {
    const entry = { keep, run };
    held.add(entry);
    started.push(run);
    return () => void held.delete(entry);
  };
  const emitter = new EventEmitter();
  const scope = new CallbackScope(
    (error, place) => void told.push([error, place]),
    {
      soon: (run) => hold(run),
      microtask: (run) => void started.push(run),
      later: (run, _milliseconds, keep) => hold(run, keep),
      every: (run, _milliseconds, keep) => hold(run, keep),
    },
  );
  return {
    emitter,
    held,
    scope,
    start: (way: Way, run: () => void): (() => void) => {
      if (way === "later" || way === "every") return scope[way](way, run, 5);
      if (way === "listen") {
        const stop = scope.listen(way, emitter, "news", run);
        started.push(() => void emitter.emit("news"));
        return stop;
      }
      return scope[way](way, run);
    },
    started,
    told,
  };
}

/** Let promises settle, and whatever was chained to them. */
const settle = (): Promise<void> =>
  new Promise((resolve) => setImmediate(resolve));

async function fails(way: Way): Promise<void> {
  const { start, started, told } = open();
  const thrown = new Error("thrown");
  const rejected = new Error("rejected");
  let runs = 0;
  for (const run of [
    () => {
      throw thrown;
    },
    async () => {
      throw rejected;
    },
    () => undefined,
  ])
    start(way, () => {
      ++runs;
      return run();
    });
  const repeats = way === "every" || way === "listen";
  // One emission reaches all three listeners.
  const due = way === "listen" ? started.slice(0, 1) : started;
  for (const round of [1, 2]) {
    for (const run of due) run();
    await settle();
    assert.equal(runs, repeats ? 3 * round : 3);
    assert.deepEqual(
      told,
      Array.from({ length: repeats ? round : 1 }, () => [
        [thrown, way],
        [rejected, way],
      ]).flat(),
    );
  }
}

function stops(way: Way, how: "closed" | "withdrawn"): void {
  const { emitter, held, scope, start, started, told } = open();
  const pending = (): number => held.size + emitter.listenerCount("news");
  let runs = 0;
  const run = (): void => void ++runs;
  const withdraw = start(way, run);
  // A microtask cannot be cancelled, so nothing is held for it.
  assert.equal(pending(), way === "microtask" ? 0 : 1);
  if (how === "withdrawn") {
    withdraw();
    withdraw();
  } else {
    assert.equal(scope.closed, false);
    scope.close();
    scope.close();
    assert.equal(scope.closed, true);
  }
  assert.equal(pending(), 0);
  for (const due of started) due();
  assert.equal(runs, 0);
  if (how === "closed") {
    started.length = 0;
    start(way, run)();
    // The case adds the emission itself.
    assert.equal(started.length, way === "listen" ? 1 : 0);
    assert.equal(pending(), 0);
    assert.equal(
      scope.run("late", () => ++runs),
      undefined,
    );
  }
  assert.deepEqual([runs, told], [0, []]);
}

async function tells(): Promise<void> {
  const { held, scope, told } = open();
  const inner = new Error("inner");
  const outer = scope.run("outer", () => {
    const answer = scope.run("inner", () => {
      throw inner;
    });
    return [answer, "went on"];
  });
  assert.deepEqual(outer, [undefined, "went on"]);
  assert.deepEqual(told.splice(0), [[inner, "inner"]]);

  scope.run("text", () => {
    throw "no error";
  });
  const [[error, place]] = told.splice(0) as [[Error, string]];
  assert.ok(error instanceof Error);
  assert.deepEqual(
    [error.message, error.cause, place],
    ["no error", "no error", "text"],
  );

  // The caller has this promise, so the scope tells nothing of it.
  const work = scope.run("work", () => Promise.reject(inner))!;
  await assert.rejects(work, inner);
  assert.deepEqual(told, []);
  scope.follow("work", work);
  await settle();
  assert.deepEqual(told.splice(0), [[inner, "work"]]);

  scope.later("short", () => undefined, 5);
  scope.every("long", () => undefined, 5, true);
  assert.deepEqual(
    [...held].map(({ keep }) => keep),
    [false, true],
  );

  scope.follow("late", Promise.reject(inner));
  scope.run("closing", () => {
    scope.close();
    throw inner;
  });
  await settle();
  assert.deepEqual(told, [], "a failure after the end was told");
}

function escapes(): void {
  const refusal = new Error("the receiver failed");
  const places: string[] = [];
  let due: (() => void) | undefined;
  const scope = new CallbackScope(
    (_error, place) => {
      places.push(place);
      throw refusal;
    },
    {
      soon: (run) => {
        due = run;
        return () => undefined;
      },
      microtask: () => undefined,
      later: () => () => undefined,
      every: () => () => undefined,
    },
  );
  scope.soon("outer", () => {
    scope.run("inner", () => {
      throw new Error("inner");
    });
  });
  assert.throws(
    () => due!(),
    (error) => error === refusal,
  );
  assert.deepEqual(places, ["inner"]);
}

function leaves(): void {
  const { emitter, scope, told } = open();
  const lost = new Error("lost");
  const leave = scope.listen("child", emitter, "error", (error: Error) => {
    throw error;
  });
  emitter.emit("error", lost);
  assert.deepEqual(told.splice(0), [[lost, "child"]]);
  leave();
  emitter.emit("error", lost);
  scope.listen("child", emitter, "error", () => undefined);
  scope.close();
  emitter.emit("error", lost);
  assert.equal(emitter.listenerCount("error"), 1);

  const late = new EventEmitter();
  scope.listen("late", late, "error", () => undefined);
  late.emit("error", lost);
  assert.deepEqual(told, []);
}

async function runsOnNode(): Promise<void> {
  const order: string[] = [];
  const scope = new CallbackScope((error) => {
    throw error;
  });
  const note = (name: string) => (): void => void order.push(name);
  scope.soon("soon", note("soon"));
  scope.microtask("microtask", note("microtask"));
  note("now")();
  await settle();
  assert.deepEqual(order.splice(0), ["now", "microtask", "soon"]);

  scope.later("later", note("later"), 5_000);
  scope.every("every", note("every"), 7_000);
  await expireTimer(5_000);
  await expireTimer(7_000);
  await expireTimer(7_000);
  assert.deepEqual(order, ["later", "every", "every"]);
  scope.later("never", note("never"), 5_000);
  scope.close();
  assert.deepEqual(expireAllTimers(), []);
  assert.equal(order.length, 3);
}
