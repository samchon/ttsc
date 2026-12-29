import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";

import { StartedChild } from "../../../../../packages/ttsc/src/system/process/StartedChild";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { expireAllTimers } from "../../../../utils/src/internal/expireAllTimers";
import { expireTimer } from "../../../../utils/src/internal/expireTimer";
import { AuthoredHostProcess } from "../../internal/AuthoredHostProcess";
import { RefusedHostProcess } from "../../internal/RefusedHostProcess";

/**
 * Verifies an owner of a child learns of every refusal and end in one way, and
 * that nothing the child does or lacks ends the owner's process.
 *
 * 1. Refuse a start in each form that `spawn` has: an event of a child with pipes,
 *    of one without, and a throw. Each answers with the system's error, takes a
 *    request and gets no signal. A wrong argument is thrown.
 * 2. End a child whose descendant keeps a pipe: the exit is told at once, the end
 *    only after the pipes. Errors of the child and its pipes harm nobody.
 * 3. Stop a child that does not listen, one that ends in time, and one that has
 *    ended.
 * 4. Hold a background child twice and leave in turn, then abandon it.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual StartedChild owns authored children that report their events as Node does. The case observes its answers, the signals that reach the child and what keeps the event loop.
 * @evidence contracts/testing.md#independent-expectations The case creates each error, exit and signal itself, so it knows the one answer of each.
 * @evidence contracts/testing.md#distinguishing-cases Every form of a refusal takes the same row, with a code of a shortage and with another one. An owner that waits for the pipes at the exit, signals an unset process id or releases at the first leave fails here.
 * @evidence contracts/testing.md#execution-ownership A source unit without files. It ends the grace periods itself and starts no process.
 */
export async function test_started_child_answers_every_refusal_and_end(): Promise<void> {
  const failures = new TestFailureLedger();
  for (const form of ["with pipes", "without pipes", "thrown"] as const)
    for (const code of ["EMFILE", "ENOENT"])
      await failures.rowAsync(`${code} ${form}`, () => refuses(form, code));
  failures.row("a wrong argument", throws);
  await failures.rowAsync("the end of a child", ends);
  await failures.rowAsync("the stop of a child", stops);
  await failures.rowAsync("a background child", holds);
  failures.throwIfFailed("a child was not answered for");
}

async function refuses(
  form: "thrown" | "with pipes" | "without pipes",
  code: string,
): Promise<void> {
  const error = Object.assign(new Error(`spawn ${code}`), {
    code,
    errno: -24,
    syscall: "spawn tool",
  });
  const refused =
    form === "thrown"
      ? undefined
      : new RefusedHostProcess(error, form === "with pipes");
  const child = StartedChild.start(() => {
    if (refused === undefined) throw error;
    return refused.child;
  });
  assert.deepEqual(
    [child.refused, child.running, child.pid],
    [true, false, undefined],
  );
  assert.equal(child.process, refused?.child);
  child.stdin.write("a request\n");
  child.signal("SIGTERM");
  child.stop(5_000);
  assert.deepEqual(expireAllTimers(), []);
  assert.deepEqual(await child.exited, { kind: "refused", error });
  assert.deepEqual(await child.ended, { kind: "refused", error });
  assert.equal(child.shortage, code === "EMFILE");
  assert.deepEqual(refused?.signals ?? [], []);
  assert.notEqual(refused?.unheard, true);
  child.abandon();
}

function throws(): void {
  const wrong = Object.assign(new TypeError("the argument is no string"), {
    code: "ERR_INVALID_ARG_TYPE",
  });
  assert.throws(
    () =>
      StartedChild.start(() => {
        throw wrong;
      }),
    (error) => error === wrong,
  );
}

function start(
  program: AuthoredHostProcess.IProgram,
  background?: boolean,
): { child: StartedChild; host: AuthoredHostProcess } {
  const host = new AuthoredHostProcess(program, {
    args: [],
    binary: "tool",
    options: {},
  });
  const child = StartedChild.start(
    () => host as unknown as ChildProcess,
    background,
  );
  return { child, host };
}

async function ends(): Promise<void> {
  const { child, host } = start({});
  assert.deepEqual(
    [child.refused, child.running, child.pid],
    [false, true, host.pid],
  );
  assert.equal(child.stdout, host.stdout);
  const first = new Error("the signal was refused");
  host.emit("error", first);
  host.emit("error", new Error("a second one"));
  for (const stream of [child.stdin, child.stdout, child.stderr])
    stream.emit("error", new Error("a broken pipe"));

  let ended = false;
  void child.ended.then(() => (ended = true));
  host.exitCode = 3;
  host.emit("exit", 3, null);
  const end = { kind: "closed", code: 3, signal: null, error: first };
  assert.deepEqual(await child.exited, end);
  assert.equal(child.running, false);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ended, false, "an open pipe did not delay the end");
  host.emit("close", 3, null);
  assert.deepEqual(await child.ended, end);
  child.signal("SIGKILL");
  child.stop(5_000);
  assert.deepEqual([host.signals, expireAllTimers()], [[], []]);
  assert.equal(child.shortage, false);
}

async function stops(): Promise<void> {
  const deaf = start({ ignores: ["SIGTERM"] });
  deaf.child.stop(5_000);
  assert.deepEqual(deaf.host.signals, ["SIGTERM"]);
  await expireTimer(5_000);
  assert.deepEqual(deaf.host.signals, ["SIGTERM", "SIGKILL"]);
  assert.deepEqual(await deaf.child.ended, {
    kind: "closed",
    code: null,
    signal: "SIGKILL",
  });

  const slow = start({ ignores: ["SIGTERM"] });
  slow.child.stop(5_000);
  slow.host.exit(0);
  await slow.child.ended;
  assert.deepEqual(expireAllTimers(), [], "the grace outlived the child");
  assert.deepEqual(slow.host.signals, ["SIGTERM"]);
}

async function holds(): Promise<void> {
  const { child, host } = start({}, true);
  const channel = { held: true };
  assert.equal(host.held, false);
  Object.assign(host, {
    channel: {
      ref: () => void (channel.held = true),
      unref: () => void (channel.held = false),
    },
  });
  const leave = child.hold();
  const other = child.hold();
  assert.deepEqual([host.held, channel.held], [true, true]);
  leave();
  leave();
  assert.equal(host.held, true, "one leave released another holder");
  other();
  assert.deepEqual([host.held, channel.held], [false, false]);

  const last = child.hold();
  child.abandon();
  assert.equal(host.held, false);
  last();
  child.hold();
  assert.equal(host.held, false, "an abandoned child was held");
  assert.deepEqual(
    [child.stdin, child.stdout, child.stderr].map(({ destroyed }) => destroyed),
    [true, true, true],
  );
  assert.deepEqual(host.signals, []);
  assert.equal((await child.exited).kind, "closed");

  const kept = start({});
  kept.child.hold()();
  assert.equal(kept.host.held, true, "a leave released a foreground child");
}
