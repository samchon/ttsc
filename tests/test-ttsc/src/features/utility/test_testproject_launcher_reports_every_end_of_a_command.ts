import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import type childProcess from "node:child_process";
import { EventEmitter } from "node:events";

/**
 * Verifies the asynchronous launcher of the E2E cases starts exactly the
 * command it was given and reports how it ended.
 *
 * 1. Start a launcher script and another program with input and an environment,
 *    and compare the whole request.
 * 2. Answer with split output, an absent program, a signal, a pipe that closed
 *    early and output past the limit, and compare each result.
 * 3. Refuse input of another type before anything starts.
 *
 * @evidence contracts/testing.md#behavioral-verification The real launcher runs against a child the case plays through Node's stream and process events.
 * @evidence contracts/testing.md#independent-expectations Node documents that an absent program emits an error before its close, that a signalled child closes without a code, and that chunks may end anywhere, also inside a character.
 * @evidence contracts/testing.md#distinguishing-cases Launcher scripts need Node and other programs do not. Values of the caller win over the tool defaults. Own error output is kept where the program printed some and replaced by the cause where it did not. Overflow ends the child once and still waits for its close, also when it cannot be ended.
 * @evidence contracts/testing.md#execution-ownership An in-process unit; no process starts.
 */
export async function test_testproject_launcher_reports_every_end_of_a_command(): Promise<void> {
  class Child extends EventEmitter {
    public readonly pid: number | undefined = 42;
    public readonly stdout = new EventEmitter();
    public readonly stderr = new EventEmitter();
    public readonly signals: unknown[] = [];
    public input: unknown;
    public readonly stdin = Object.assign(new EventEmitter(), {
      end: (input: unknown) => void (this.input = input),
    });
    public kill(signal: string): boolean {
      this.signals.push(signal);
      return true;
    }
  }
  const run = async (
    play: (child: Child) => void,
    options: object = {},
    command = "program",
  ) => {
    const child = new Child();
    const requests: unknown[][] = [];
    const running = TestProject.spawnAsync(command, ["one", "a b"], options, ((
      ...request: unknown[]
    ) => {
      requests.push(request);
      return child;
    }) as unknown as typeof childProcess.spawn);
    play(child);
    const result = await running;
    assert.equal(requests.length, 1);
    return {
      child,
      result,
      command: requests[0]![0],
      args: requests[0]![1],
      options: requests[0]![2] as childProcess.SpawnOptions,
    };
  };
  const close =
    (code: number | null, signal: string | null = null) =>
    (child: Child): void =>
      void child.emit("close", code, signal);

  const bytes = Buffer.from("prefix:λ-input:suffix");
  const launched = await run(
    close(0),
    {
      cwd: "folder",
      input: bytes.subarray(7, -7),
      env: { TTSC_BINARY: "selected", GOCACHE: "cache", OWN: "1" },
    },
    TestProject.TTSC_BIN,
  );
  assert.equal(launched.command, process.execPath);
  assert.deepEqual(launched.args, [TestProject.TTSC_BIN, "one", "a b"]);
  assert.equal(String(launched.child.input), "λ-input");
  assert.equal(launched.options.cwd, "folder");
  assert.equal(launched.options.windowsHide, true);
  assert.deepEqual(launched.options.env, {
    ...process.env,
    TTSC_TSGO_BINARY: TestProject.TSGO_BINARY,
    TTSC_BINARY: "selected",
    GOCACHE: "cache",
    OWN: "1",
  });
  assert.deepEqual((await run(close(0), {}, TestProject.TTSX_BIN)).args, [
    TestProject.TTSX_BIN,
    "one",
    "a b",
  ]);

  const other = await run(
    (child) => {
      const text = Buffer.from("aλb");
      child.stdout.emit("data", text.subarray(0, 2));
      child.stderr.emit("data", Buffer.from("warned"));
      child.stdout.emit("data", text.subarray(2));
      close(7)(child);
    },
    { input: "text" },
  );
  assert.deepEqual([other.command, other.args], ["program", ["one", "a b"]]);
  assert.equal(other.options.env!.TTSC_BINARY, TestProject.NATIVE_BINARY);
  assert.equal(other.child.input, "text");
  assert.deepEqual(other.result, {
    pid: 42,
    status: 7,
    signal: null,
    error: undefined,
    stdout: "aλb",
    stderr: "warned",
    output: [null, "aλb", "warned"],
  });

  const absent = Object.assign(new Error("spawn program ENOENT"), {
    code: "ENOENT",
  });
  const missing = await run((child) => {
    Object.assign(child, { pid: undefined });
    child.emit("error", absent);
    close(-2)(child);
  });
  assert.equal(missing.result.error, absent);
  assert.deepEqual(
    [missing.result.pid, missing.result.status, missing.result.stderr],
    [0, -2, "spawn program ENOENT"],
  );
  const ended = await run(close(null, "SIGTERM"));
  assert.deepEqual(
    [ended.result.status, ended.result.signal, ended.result.error],
    [null, "SIGTERM", undefined],
  );
  const broken = Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
  for (const stream of ["stdin", "stdout", "stderr"] as const) {
    const early = await run((child) => {
      child.stderr.emit("data", Buffer.from("own words"));
      child[stream].emit("error", broken);
      child[stream].emit("error", absent);
      close(1)(child);
    });
    assert.equal(early.result.error, broken, "the first error is the cause");
    assert.equal(early.result.stderr, "own words");
  }

  const limit = 1024;
  const flood = Buffer.alloc(limit + 1, "a");
  const flooded = await run(
    (child) => {
      child.stdout.emit("data", flood);
      child.stdout.emit("data", flood);
      close(null, "SIGKILL")(child);
    },
    { killSignal: "SIGKILL", maxBuffer: limit },
  );
  assert.deepEqual(flooded.child.signals, ["SIGKILL"]);
  assert.equal(flooded.result.stdout.length, limit);
  assert.equal((flooded.result.error as NodeJS.ErrnoException).code, "ENOBUFS");
  assert.equal(flooded.result.signal, "SIGKILL");
  const denied = new Error("kill EPERM");
  const stubborn = await run(
    (child) => {
      child.kill = (signal) => {
        child.signals.push(signal);
        throw denied;
      };
      child.stderr.emit("data", flood);
      close(0)(child);
    },
    { maxBuffer: limit },
  );
  assert.deepEqual(stubborn.child.signals, ["SIGTERM"]);
  assert.equal((stubborn.result.error as AggregateError).errors[1], denied);

  await assert.rejects(
    TestProject.spawnAsync("program", [], { input: 1 }, (() =>
      assert.fail(
        "nothing may start",
      )) as unknown as typeof childProcess.spawn),
    TypeError,
  );
}
