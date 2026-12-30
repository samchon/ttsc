import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { Worker } from "node:worker_threads";

import { CapabilityPluginResolver } from "../../../../../packages/ttsc/src/plugin/CapabilityPluginResolver";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

type Edge = NonNullable<
  ConstructorParameters<typeof CapabilityPluginResolver>[0]
>;

/** A thread that answers with every message it has received so far. */
const ANSWERING = `
  const { parentPort } = require("node:worker_threads");
  const seen = [];
  parentPort.on("message", ({ kind, id, handle }) => {
    if (kind === "close") return parentPort.close();
    seen.push([kind, handle]);
    if (id === undefined) return;
    const value =
      kind === "resolve"
        ? { handle: id, plugins: seen.slice(), status: "resolved" }
        : kind === "current"
          ? true
          : undefined;
    parentPort.postMessage({ id: -id, kind: "reply", value: "of another" });
    parentPort.postMessage({ id, kind: "reply", value });
  });
`;

/**
 * A thread that asks for a command once its request is withdrawn, tells what it
 * received for it and then fails its own cleanup.
 */
const LATE = `
  const v8 = require("node:v8");
  const {
    MessageChannel,
    parentPort,
    receiveMessageOnPort,
  } = require("node:worker_threads");
  parentPort.on("message", ({ kind, id, cancel, options }) => {
    if (kind === "close") return parentPort.close();
    Atomics.wait(new Int32Array(cancel), 0, 0);
    const done = new SharedArrayBuffer(4);
    const { port1, port2 } = new MessageChannel();
    const command = { args: [], boundary: "", command: "tool", done, id };
    parentPort.postMessage(
      options.capability === "portless"
        ? { ...command, kind: "command", options: {} }
        : { ...command, kind: "command", options: {}, port: port2 },
      options.capability === "portless" ? [] : [port2],
    );
    Atomics.wait(new Int32Array(done), 0, 0);
    const received = receiveMessageOnPort(port1);
    port1.close();
    parentPort.postMessage({
      id: -id,
      told: received === undefined ? null : v8.deserialize(received.message),
    });
    parentPort.postMessage({
      id,
      kind: "reply",
      thrown: { message: "cleanup", name: "Error" },
    });
  });
`;

/** A thread that ends its first request this way. */
const failing = (statement: string): string =>
  `require("node:worker_threads").parentPort.on("message", () => {
     ${statement}
   });`;

/**
 * Verifies the owner of capability queries settles every command, request and
 * thread it was given, and says so when it closes.
 *
 * A language server closes this owner when it stops. A command it forgot keeps
 * running after the editor is gone, a request it forgot never returns, and a
 * failure it forgot is a clean stop that was none.
 *
 * 1. Run commands that end, fail, are cancelled before and while they run, and
 *    lose their end.
 * 2. Close with a command running, and close again.
 * 3. Cancel a request whose answer is already on its way, and send one that cannot
 *    be sent.
 * 4. Lose the thread to an error and to an exit.
 * 5. Refuse the thread its discard, its close and a command that comes too late.
 *
 * @evidence contracts/testing.md#behavioral-verification The production owner runs with its real queue, signals and thread events; the case reads its promises and what reached the command and the thread.
 * @evidence contracts/testing.md#independent-expectations Every reason, failure and exit code is authored here and has to come back as the same object or text.
 * @evidence contracts/testing.md#distinguishing-cases A result, a failure, both times of a cancellation and an unknown end; an open, a closing and a closed owner; an answered, a withdrawn, a never sent and an unsendable request; a thrown error against an exit; a late command of a closed owner against one of an owner that lost a command.
 * @evidence contracts/testing.md#execution-ownership A unit whose commands are functions and whose thread is a few lines; the real thread belongs to `test_capability_worker_keeps_each_request_with_its_own_environment`.
 */
export async function test_capability_owner_settles_every_command_request_and_thread(): Promise<void> {
  const create = (edge: Partial<Edge> = {}): CapabilityPluginResolver =>
    new CapabilityPluginResolver({
      env: () => ({}),
      execute: () => assert.fail("no command was asked for"),
      start: () => assert.fail("no thread is needed"),
      ...edge,
    });
  const listeners = (signal: AbortSignal): number =>
    getEventListeners(signal, "abort").length;
  const closed = /capability resolver is closed/;
  const options = { capability: "lsp" };
  const output = {
    output: [null, "out", ""],
    pid: 7,
    signal: null,
    status: 0,
    stderr: "",
    stdout: "out",
  };
  /** Runs until its signal says otherwise. */
  const endless: Edge["execute"] = (_command, _args, _options, signal) =>
    new Promise((_resolve, reject) =>
      signal!.addEventListener("abort", () => reject(signal!.reason), {
        once: true,
      }),
    );

  // 1. Commands of an open owner.
  let execute: Edge["execute"] = async (command, args, given, signal) => {
    assert.deepEqual([command, args, given], ["tool", ["verb"], { cwd: "at" }]);
    assert.equal(signal!.aborted, false);
    return output;
  };
  const relay: Edge["execute"] = (...props) => execute(...props);
  const commands = create({ execute: relay });
  const run = (owner: CapabilityPluginResolver, signal?: AbortSignal) =>
    owner.runCommand("tool", ["verb"], { cwd: "at" }, { signal });
  const quiet = new AbortController();
  assert.equal(await run(commands, quiet.signal), output);
  assert.equal(listeners(quiet.signal), 0, "the caller's signal is let go");

  const reason = new Error("the caller's reason");
  const early = new AbortController();
  early.abort(reason);
  execute = async (_command, _args, _options, signal) => {
    assert.equal(signal!.aborted, true, "withdrawn before it starts");
    throw signal!.reason;
  };
  await assert.rejects(run(commands, early.signal), (e) => e === reason);
  const late = new AbortController();
  execute = endless;
  const cancelled = run(commands, late.signal);
  assert.equal(listeners(late.signal), 1);
  late.abort(reason);
  await assert.rejects(cancelled, (e) => e === reason);
  assert.equal(listeners(late.signal), 0);

  const failure = new Error("the tool failed");
  execute = async () => {
    throw failure;
  };
  await assert.rejects(run(commands), (e) => e === failure);
  // An operation may end with a cancellation of its own making.
  const own = new DOMException("stopped", "AbortError");
  execute = async () => {
    throw own;
  };
  await assert.rejects(run(commands), (e) => e === own);
  execute = async () => output;
  assert.equal(await run(commands), output, "a failure closes nothing");
  await assert.rejects(commands.close(), (error: AggregateError) => {
    assert.equal(error.errors.length, 1, "a cancellation is no failure");
    assert.equal(error.errors[0], failure);
    return true;
  });
  await assert.rejects(run(commands), closed);

  execute = async (_command, _args, _options, _signal, observe) => {
    observe!("unknown");
    return output;
  };
  const unknown = create({ execute: relay });
  assert.equal(await run(unknown), output);
  execute = () => assert.fail("a closed owner starts nothing");
  await assert.rejects(run(unknown), closed);
  await assert.rejects(unknown.resolve(options), closed);
  await unknown.close();

  // 2. A command that runs when the owner closes.
  const ended: string[] = [];
  const busy = create({
    execute: async (...props) => {
      try {
        return await endless(...props);
      } finally {
        await new Promise((resolve) => setImmediate(resolve));
        ended.push("command");
      }
    },
  });
  const running = assert.rejects(run(busy), { name: "AbortError" });
  const closing = busy.close();
  assert.equal(busy.close(), closing);
  await closing;
  assert.equal(ended.length, 1, "the owner waits for its command");
  await running;

  // 3. Requests of a thread that answers.
  const answering = () => new Worker(ANSWERING, { eval: true });
  let withdraw = (): void => undefined;
  const asked = create({
    env: () => {
      withdraw();
      return {};
    },
    start: answering,
  });
  const first = await asked.resolve(options);
  assert.equal(await first.isCurrent(), true);
  await assert.rejects(
    asked.resolve(options, { signal: AbortSignal.abort(reason) }),
    (e) => e === reason,
    "the thread never hears of it",
  );
  const racing = new AbortController();
  // The microtask runs once the request is sent, before any answer arrives.
  withdraw = () => queueMicrotask(() => racing.abort(reason));
  await assert.rejects(
    asked.resolve(options, { signal: racing.signal }),
    (e) => e === reason,
  );
  assert.equal(listeners(racing.signal), 0);
  const unsent = new Error("no environment");
  withdraw = () => {
    throw unsent;
  };
  await assert.rejects(asked.resolve(options), (e) => e === unsent);
  withdraw = () => undefined;
  const last = await asked.resolve(options);
  assert.deepEqual(last.plugins, [
    ["resolve", undefined],
    ["current", 1],
    ["resolve", undefined],
    ["discard", 3],
    ["resolve", undefined],
  ]);
  await first.release();
  await first.release();
  assert.equal(await first.isCurrent(), false);
  assert.equal(await last.isCurrent(), true);
  await asked.close();
  assert.equal(await last.isCurrent(), false, "a closed owner proves nothing");
  await last.release();

  const leaving = create({ start: answering });
  await leaving.resolve(options);
  const pending = leaving.resolve(options);
  const left = leaving.close();
  await assert.rejects(pending, { name: "AbortError" });
  await left;

  // 4. A thread that is lost.
  const ledger = new TestFailureLedger();
  for (const [statement, rejected, retained] of [
    [`throw new Error("lost");`, /lost/, /lost/],
    [
      "process.exit(3);",
      /worker exited 3 before replying/,
      /worker exited 3 unexpectedly/,
    ],
  ] as const)
    await ledger.rowAsync(statement, async () => {
      const lost = create({
        start: () => new Worker(failing(statement), { eval: true }),
      });
      const [active, queued] = await Promise.allSettled([
        lost.resolve(options),
        lost.resolve(options),
      ]);
      assert.equal(active.status, "rejected");
      assert.equal(queued.status, "rejected", "no other thread is started");
      assert.match(String((active as PromiseRejectedResult).reason), rejected);
      await assert.rejects(lost.resolve(options), closed);
      await assert.rejects(lost.close(), (error: AggregateError) => {
        assert.match(String(error.errors[0]), retained);
        return true;
      });
    });
  ledger.throwIfFailed("a lost thread left a request or its cause behind");

  // 5. A thread the owner cannot tell, and a command nobody may start.
  const refusing = (kind: string, env: Edge["env"] = () => ({})) =>
    create({
      env,
      start: () => {
        const thread = answering();
        const post = thread.postMessage.bind(thread);
        thread.postMessage = (message: { kind: string }) => {
          if (message.kind === kind) throw unsent;
          post(message);
        };
        return thread;
      },
    });
  const failures = async (
    operation: Promise<unknown>,
  ): Promise<readonly unknown[]> => {
    const [settled] = await Promise.allSettled([operation]);
    return settled.status === "fulfilled"
      ? []
      : (settled.reason as AggregateError).errors;
  };
  const undiscarded = new AbortController();
  const keeping = refusing("discard", () => {
    queueMicrotask(() => undiscarded.abort(reason));
    return {};
  });
  assert.deepEqual(
    await failures(keeping.resolve(options, { signal: undiscarded.signal })),
    [reason, unsent],
  );
  assert.deepEqual(await failures(keeping.close()), [unsent]);
  const unclosed = refusing("close");
  await unclosed.resolve(options);
  const [untold] = await failures(unclosed.close());
  assert.equal(untold, unsent, "the thread is ended all the same");

  for (const [capability, explicit, told, kept] of [
    ["closed", true, /closed before command admission/, []],
    ["lost", false, /capability resolver is closed/, []],
    ["portless", true, undefined, ["TypeError"]],
  ] as const) {
    let sent = (): void => undefined;
    const active = new Promise<void>((resolve) => (sent = resolve));
    const answers: { retirement: string; thrown: Error }[] = [];
    const owner = create({
      env: () => {
        sent();
        return {};
      },
      execute: async (_command, _args, _options, _signal, observe) => {
        observe!("unknown");
        return output;
      },
      start: () => {
        const thread = new Worker(LATE, { eval: true });
        thread.on("message", ({ told }) => {
          if (told) answers.push(told);
        });
        return thread;
      },
    });
    const caller = new AbortController();
    const request = failures(
      owner.resolve({ capability }, { signal: caller.signal }),
    );
    await active;
    let closing: Promise<readonly unknown[]> | undefined;
    if (explicit) closing = failures(owner.close());
    else {
      await run(owner);
      caller.abort(reason);
    }
    const [withdrawn, cleanup] = await request;
    if (explicit) assert.equal((withdrawn as Error).name, "AbortError");
    else assert.equal(withdrawn, reason);
    assert.equal((cleanup as Error).message, "cleanup");
    assert.deepEqual(
      (await (closing ?? failures(owner.close()))).map(
        (failure) => (failure as Error).name,
      ),
      kept,
    );
    if (told === undefined) assert.deepEqual(answers, []);
    else {
      assert.deepEqual(
        answers.map(({ retirement }) => retirement),
        ["not-started"],
      );
      assert.match(answers[0]!.thrown.message, told);
    }
  }
}
