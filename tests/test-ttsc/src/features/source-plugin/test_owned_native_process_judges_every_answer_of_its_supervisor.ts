import assert from "node:assert/strict";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";

import { OwnedNativeProcess } from "../../../../../packages/ttsc/src/internal/OwnedNativeProcess";
import { TestProject } from "../../../../utils/src/TestProject";

type Options = Parameters<typeof OwnedNativeProcess.run>[2];

/** The supervisor as its owner sees it. */
interface ISupervisor {
  args: readonly string[];
  binary: string;

  /** End the helper, after it wrote `receipt`. */
  close: (receipt?: unknown) => void;
  child: EventEmitter;
  options: SpawnOptions;

  /** The command it was given, once it was. */
  payload: Promise<Record<string, unknown>>;
  receiptFile: string;
  stderr: PassThrough;

  /** Settles when the owner withdraws the command. */
  stdinEnded: Promise<void>;
  stdout: PassThrough;
}

/** What the platform helper reports of a command it joined. */
const joined = {
  cancelled: false,
  cleanup: {
    boundaryEmpty: true,
    directChildJoined: true,
    orphanReaping: "owned",
  },
  pid: 7,
  signal: null,
  status: 0,
  version: 1,
};

/**
 * Verifies the owner of a native command sends it whole, reports exactly how it
 * ended, and believes nothing less than a complete receipt of its retirement.
 *
 * Source and cache folders are released on this answer. A command whose end is
 * only assumed can still be reading them, so an unproven end must keep the
 * exchange on disk and say so.
 *
 * 1. Compare the helper's launch and the command it is sent.
 * 2. Return every way a command ends, with its output in the asked encoding.
 * 3. Withdraw a command whose output is too large, or whose caller cancelled, and
 *    keep the first reason. Break the helper's input after the command was
 *    sent, and refuse the start itself.
 * 4. Refuse each incomplete or contradictory receipt, naming only its lifetime
 *    fields.
 *
 * @evidence contracts/testing.md#behavioral-verification The production owner runs whole; its helper is supplied and answers through the real receipt file and streams.
 * @evidence contracts/testing.md#independent-expectations The protocol of version 1 is authored here as literals, both what is sent and what is answered.
 * @evidence contracts/testing.md#distinguishing-cases Text, encoded and sliced input, a relative folder, a status, a signal, a missing program, output limits, cancellation before, during and after the command, a helper that cannot start, dies silently or answers one wrong field at a time.
 * @evidence contracts/testing.md#execution-ownership A unit over one private folder; the helper is supplied, so no process starts.
 */
export async function test_owned_native_process_judges_every_answer_of_its_supervisor(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-owned-supervisor-"),
  );
  const binary = path.join(root, "helper");
  const run = async (
    act: (supervisor: ISupervisor) => unknown,
    options: Options = {},
    signal?: AbortSignal,
  ) => {
    let supervisor: ISupervisor | undefined;
    const states: string[] = [];
    let outcome: unknown;
    let error: unknown;
    try {
      outcome = await OwnedNativeProcess.run(
        "tool",
        ["build", 'a "b" $c'],
        {
          cwd: root,
          env: { TTSC_BINARY: binary, TTSC_UNSET: undefined },
          ...options,
        },
        signal,
        (state) => states.push(state),
        (file, args, given) => {
          const stdin = new PassThrough();
          const chunks: Buffer[] = [];
          stdin.on("data", (chunk: Buffer) => chunks.push(chunk));
          const piped = (index: 1 | 2): boolean =>
            (given.stdio as unknown[])[index] === "pipe";
          const stdout = new PassThrough();
          const stderr = new PassThrough();
          const child = Object.assign(new EventEmitter(), {
            pid: 5,
            stderr: piped(2) ? stderr : null,
            stdin,
            stdout: piped(1) ? stdout : null,
          });
          const receiptFile = args[2]!;
          supervisor = {
            args,
            binary: file,
            child,
            close: (receipt) => {
              if (receipt !== undefined)
                fs.writeFileSync(
                  receiptFile,
                  typeof receipt === "string"
                    ? receipt
                    : JSON.stringify(receipt),
                );
              // Streams deliver what was written before the helper is closed.
              setImmediate(() => child.emit("close", 0, null));
            },
            options: given,
            payload: new Promise((resolve) =>
              stdin.once("data", () =>
                resolve(JSON.parse(Buffer.concat(chunks).toString())),
              ),
            ),
            receiptFile,
            stderr,
            stdinEnded: new Promise((resolve) => stdin.once("end", resolve)),
            stdout,
          };
          void act(supervisor);
          return child as unknown as ChildProcess;
        },
      );
    } catch (cause) {
      error = cause;
    }
    return {
      error: error as Error | undefined,
      kept: fs.existsSync(path.dirname(supervisor!.receiptFile)),
      result: outcome as Awaited<ReturnType<typeof OwnedNativeProcess.run>>,
      states,
      supervisor: supervisor!,
    };
  };
  const answer = (receipt: unknown) => (supervisor: ISupervisor) =>
    supervisor.close(receipt);

  // 1. The launch and the command.
  const view = new DataView(new Uint8Array([9, 0, 255, 9]).buffer, 1, 2);
  for (const [name, options, extra] of [
    ["plain", {}, {}],
    ["text", { input: "é" }, { inputBase64: "w6k=" }],
    ["latin1", { encoding: "latin1", input: "é" }, { inputBase64: "6Q==" }],
    ["bytes", { input: view }, { inputBase64: "AP8=" }],
    [
      "settings",
      { argv0: "go", timeout: 50, windowsVerbatimArguments: true },
      { argv0: "go", timeoutMs: 50, windowsVerbatimArguments: true },
    ],
  ] as [string, Options, object][]) {
    let payload: unknown;
    const { error, kept, result, states, supervisor } = await run(
      async (helper) => {
        payload = await helper.payload;
        helper.close(joined);
      },
      options,
    );
    assert.equal(error, undefined, name);
    assert.deepEqual(
      payload,
      {
        args: ["build", 'a "b" $c'],
        command: "tool",
        cwd: root,
        env: { TTSC_BINARY: binary },
        version: 1,
        windowsVerbatimArguments: false,
        ...extra,
      },
      name,
    );
    assert.equal(supervisor.binary, binary);
    assert.deepEqual(supervisor.args.slice(0, 2), [
      "__source-process",
      "--result",
    ]);
    assert.equal(supervisor.args.length, 3);
    assert.deepEqual(supervisor.options.stdio, ["pipe", "pipe", "pipe"]);
    assert.equal(supervisor.options.windowsHide, true);
    assert.ok(
      path.relative(root, supervisor.receiptFile).startsWith("..") ||
        path.isAbsolute(path.relative(root, supervisor.receiptFile)),
      "the exchange stays outside the project",
    );
    assert.deepEqual([result.status, states, kept], [0, ["joined"], false]);
  }
  let relative: Record<string, unknown> = {};
  await run(
    async (helper) => {
      relative = await helper.payload;
      helper.close(joined);
    },
    { cwd: ".", projectRoot: null },
  );
  assert.ok(path.isAbsolute(relative.cwd as string));

  // 2. How a command ends.
  const print = (receipt: unknown) => (supervisor: ISupervisor) => {
    supervisor.stdout.write(Buffer.from([0xc3]));
    supervisor.stdout.write(Buffer.from([0xa9]));
    supervisor.stderr.write("noise");
    supervisor.close(receipt);
  };
  const missing = { code: "ENOENT", message: "exec: tool: not found" };
  for (const [name, change, expected, reaping] of [
    ["success", {}, [7, 0, null, undefined], "owned"],
    ["a status", { status: 23 }, [7, 23, null, undefined], "os"],
    [
      "a signal",
      { signal: "SIGSEGV", status: null },
      [7, null, "SIGSEGV", undefined],
      "windows-job",
    ],
    [
      "a missing program",
      { error: missing, pid: 0, status: null },
      [0, null, null, "ENOENT"],
      "owned",
    ],
  ] as const) {
    const { kept, result, states } = await run(
      print({
        ...joined,
        ...change,
        cleanup: { ...joined.cleanup, orphanReaping: reaping },
      }),
      { encoding: "utf8" },
    );
    assert.deepEqual(
      [
        result.pid,
        result.status,
        result.signal,
        (result.error as NodeJS.ErrnoException | undefined)?.code,
      ],
      expected,
      name,
    );
    assert.deepEqual(result.output, [null, "é", "noise"], name);
    assert.deepEqual([result.stdout, result.stderr], ["é", "noise"], name);
    assert.deepEqual([states, kept], [["joined"], false], name);
  }
  const raw = await run(print(joined));
  assert.deepEqual(raw.result.stdout, Buffer.from("é"));
  const silent = await run(answer(joined), {
    stdio: ["ignore", "ignore", "pipe"],
  });
  assert.equal(silent.result.stdout, null);
  assert.deepEqual(silent.result.stderr, Buffer.alloc(0));

  // 3. Withdrawal.
  const withdrawn = {
    ...joined,
    cancelled: true,
    signal: "SIGKILL",
    status: null,
  };
  for (const channel of ["stdout", "stderr"] as const) {
    const overflow = await run(
      async (supervisor) => {
        supervisor[channel].write("12345678");
        await new Promise((resolve) => setImmediate(resolve));
        supervisor[channel].write("9");
        await supervisor.stdinEnded;
        supervisor.close(withdrawn);
      },
      { encoding: "utf8", maxBuffer: 8 },
    );
    assert.equal(
      (overflow.result.error as NodeJS.ErrnoException).code,
      "ENOBUFS",
    );
    assert.equal(overflow.result[channel], "12345678", "what fit is kept");
  }
  const reason = new Error("the caller's reason");
  for (const late of [false, true]) {
    const controller = new AbortController();
    const cancelled = await run(
      async (supervisor) => {
        await supervisor.payload;
        controller.abort(reason);
        controller.abort(new Error("a later reason"));
        if (!late) await supervisor.stdinEnded;
        supervisor.close(late ? joined : withdrawn);
      },
      {},
      controller.signal,
    );
    assert.equal(cancelled.error, reason);
    assert.deepEqual([cancelled.states, cancelled.kept], [["joined"], false]);
  }
  const during = new AbortController();
  let admitted = false;
  const refused = await run(
    async (supervisor) => {
      during.abort(reason);
      void supervisor.payload.then(() => (admitted = true));
      await supervisor.stdinEnded;
      supervisor.close({ ...withdrawn, pid: 0 });
    },
    {},
    during.signal,
  );
  assert.equal(refused.error, reason);
  assert.equal(admitted, false, "a cancelled command is never sent");

  const absent = Object.assign(new Error("spawn helper ENOENT"), {
    code: "ENOENT",
  });
  const unstarted = await run((supervisor) => {
    Object.assign(supervisor.child, { pid: undefined });
    setImmediate(() => {
      supervisor.child.emit("error", absent);
      supervisor.close();
    });
  });
  assert.equal(unstarted.error, absent);
  assert.deepEqual(
    [unstarted.states, unstarted.kept],
    [["not-started"], false],
  );

  const deaf = await run(async (supervisor) => {
    await supervisor.payload;
    (supervisor.child as unknown as ChildProcess).stdin!.emit(
      "error",
      new Error("write EPIPE"),
    );
    supervisor.close(joined);
  });
  assert.equal(deaf.error, undefined, "the receipt decides, not the pipe");
  assert.equal(deaf.result.status, 0);
  const refusal = new Error("spawn EAGAIN");
  let exchange = "";
  await assert.rejects(
    OwnedNativeProcess.run(
      "tool",
      [],
      { cwd: root, env: { TTSC_BINARY: binary } },
      undefined,
      () => assert.fail("nothing started"),
      (_file, args) => {
        exchange = path.dirname(args[2]!);
        assert.equal(fs.existsSync(exchange), true);
        throw refusal;
      },
    ),
    refusal,
  );
  assert.notEqual(exchange, "");
  assert.equal(fs.existsSync(exchange), false);

  // 4. Receipts that prove nothing.
  const change = (fields: object) => ({ ...joined, ...fields });
  const cleanup = (fields: object) =>
    change({ cleanup: { ...joined.cleanup, ...fields } });
  const unproven = /did not confirm process-tree retirement/;
  for (const [name, receipt, message] of [
    ["none", undefined, /did not publish a completion receipt/],
    ["a cut receipt", '{"version":1', /did not publish a completion receipt/],
    ["null", null, unproven],
    ["a number", 1, unproven],
    ["a list", [], unproven],
    ["another version", change({ version: 2 }), unproven],
    ["no process", change({ pid: undefined }), unproven],
    ["a negative process", change({ pid: -1 }), unproven],
    ["a status without a process", change({ pid: 0 }), unproven],
    ["a status as text", change({ status: "0" }), unproven],
    ["no status", change({ status: undefined }), unproven],
    ["an empty signal", change({ signal: "" }), unproven],
    ["no signal field", change({ signal: undefined }), unproven],
    ["no cancellation field", change({ cancelled: undefined }), unproven],
    ["an unnamed error", change({ error: { message: "x" } }), unproven],
    ["an empty error", change({ error: null }), unproven],
    ["no cleanup", change({ cleanup: undefined }), unproven],
    ["a child not joined", cleanup({ directChildJoined: false }), unproven],
    ["descendants left", cleanup({ boundaryEmpty: false }), unproven],
    ["another reaping", cleanup({ orphanReaping: "hope" }), unproven],
  ] as [string, unknown, RegExp][]) {
    const { error, kept, states, supervisor } = await run(answer(receipt));
    const exchange = path.dirname(supervisor.receiptFile);
    try {
      assert.equal(
        error?.message,
        `ttsc: native retirement is unknown; retained protocol ${exchange}`,
        name,
      );
      assert.match((error!.cause as Error).message, message, name);
      assert.deepEqual([states, kept], [["unknown"], true], name);
    } finally {
      fs.rmSync(exchange, { force: true, recursive: true });
    }
  }
  const talkative = await run(
    answer({
      ...joined,
      cleanup: { boundaryEmpty: [1], secret: "x" },
      error: { code: "E", message: { secret: "x" }, secret: "x" },
      output: "secret",
    }),
  );
  fs.rmSync(path.dirname(talkative.supervisor.receiptFile), {
    recursive: true,
  });
  assert.deepEqual(
    (talkative.error!.cause as Error).cause as Record<string, unknown>,
    {
      cancelled: false,
      cleanup: {
        boundaryEmpty: { $ttscValue: "array" },
        directChildJoined: undefined,
        orphanReaping: undefined,
      },
      error: { code: "E", message: { $ttscValue: "object" } },
      pid: 7,
      signal: null,
      status: 0,
      version: 1,
    },
  );
}
