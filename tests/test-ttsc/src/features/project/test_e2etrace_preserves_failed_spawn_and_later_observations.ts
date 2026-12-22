import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import type childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";

import { E2ETrace } from "../../../../../packages/ttsc/src/internal/E2ETrace";

/**
 * Verifies the process trace records what each command returned, without
 * changing it, and goes silent once a record is lost.
 *
 * 1. Observe a failed start, then every shape of returned output, in one trace.
 * 2. Observe the events of an asynchronous child, also one that never started.
 * 3. Block the file of one output and require the trace to stay closed, while the
 *    commands still return.
 * 4. Open an attempt in one folder and settle it after another was selected.
 *
 * @evidence contracts/testing.md#behavioral-verification The real tracer writes its files in an owned folder; the case returns the results a command would and reads the files back.
 * @evidence contracts/testing.md#independent-expectations The results are copied from what Node returns: no pid, no status and no streams with ENOENT, null for ignored streams, and text or bytes by encoding. Every expected record is spelled from them.
 * @evidence contracts/testing.md#distinguishing-cases Null, undefined, empty and filled output differ, as do an exit code, a signal and a failed start. A lost record closes its own folder for good, and a folder selected later is observed.
 * @evidence contracts/testing.md#execution-ownership An in-process unit; TestProject owns the folders and no process starts.
 */
export function test_e2etrace_preserves_failed_spawn_and_later_observations(): void {
  type Returned = childProcess.SpawnSyncReturns<string | Buffer>;
  type Row = {
    event: string;
    instance: string;
    invocation: string;
    sequence: number;
    writerPid: number;
    pid: number | null;
    argv: string[];
    cwd: string | null;
    data: Record<string, unknown>;
  };
  const folder = (name: string): string =>
    TestProject.tmpdir(`ttsc-trace-${name}-`);
  const rows = (root: string): Row[] =>
    fs
      .readdirSync(root)
      .filter((name) => name.endsWith(".jsonl"))
      .flatMap((name) =>
        fs
          .readFileSync(path.join(root, name), "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Row),
      );
  const returns = (fields: object): Returned =>
    ({
      pid: 42,
      status: 0,
      signal: null,
      output: null,
      stdout: null,
      stderr: null,
      ...fields,
    }) as unknown as Returned;
  const observe = (root: string, returned: Returned, cwd?: string): void =>
    assert.equal(
      E2ETrace.synchronous(
        "program",
        ["one"],
        { cwd },
        "origin",
        () => returned,
        root,
      ),
      returned,
      "the caller gets the very object",
    );

  const main = folder("main");
  const absent = Object.assign(new Error("spawnSync program ENOENT"), {
    code: "ENOENT",
    errno: -2,
    syscall: "spawnSync program",
    path: "program",
  });
  const error = {
    name: "Error",
    message: "spawnSync program ENOENT",
    code: "ENOENT",
    errno: -2,
    syscall: "spawnSync program",
  };
  const failed = { pid: 0, status: null, error: absent };
  const text = (value: string) => ({
    text: value,
    representation: "returned-string",
  });
  for (const [label, returned, expected, streams] of [
    ["failed start", failed, { status: null, error }, [null, null]],
    [
      "failed start without streams",
      { ...failed, stdout: undefined, stderr: undefined },
      { status: null, error },
      [null, null],
    ],
    [
      "text",
      { stdout: "out", stderr: "" },
      { status: 0 },
      [text("out"), text("")],
    ],
    [
      "bytes",
      { stdout: Buffer.from([0xff, 0x00]), stderr: Buffer.alloc(0) },
      { status: 0 },
      [Buffer.from([0xff, 0x00]), Buffer.alloc(0)],
    ],
    ["ignored streams", {}, { status: 0 }, [null, null]],
    ["exit code", { status: 7 }, { status: 7 }, [null, null]],
    [
      "signal",
      { status: null, signal: "SIGKILL" },
      { status: null, signal: "SIGKILL" },
      [null, null],
    ],
  ] as const) {
    const before = rows(main).length;
    observe(main, returns(returned), label === "text" ? "folder" : undefined);
    const [attempt, result, ...rest] = rows(main).slice(before);
    assert.deepEqual(rest, [], label);
    assert.deepEqual(
      [attempt!.event, attempt!.pid, attempt!.argv, attempt!.cwd],
      [
        "process-attempt",
        null,
        ["program", "one"],
        label === "text" ? "folder" : null,
      ],
      label,
    );
    const started = !("pid" in returned);
    const { stdout, stderr, writerRuntime, ...data } = result!.data;
    assert.equal(writerRuntime, process.version);
    assert.deepEqual(
      [result!.event, result!.invocation, result!.pid, data],
      [
        "process-result",
        attempt!.invocation,
        started ? 42 : null,
        {
          origin: "origin",
          started,
          exitObserved: started,
          signal: null,
          error: null,
          ...expected,
        },
      ],
      label,
    );
    for (const [index, stream] of [stdout, stderr].entries()) {
      const wanted = streams[index]!;
      if (!Buffer.isBuffer(wanted)) assert.deepEqual(stream, wanted, label);
      else {
        const saved = stream as { path: string; bytes: number };
        assert.equal(saved.bytes, wanted.length, label);
        assert.deepEqual(fs.readFileSync(path.join(main, saved.path)), wanted);
      }
    }
  }
  const written = rows(main);
  assert.deepEqual(
    written.map(({ sequence }) => sequence),
    written.map((_, index) => index + 1),
  );
  assert.ok(written.every(({ writerPid }) => writerPid === process.pid));

  const events = (
    root: string,
    pid: number | undefined,
    play: (child: EventEmitter) => void,
  ): unknown[] => {
    const child = Object.assign(new EventEmitter(), { pid });
    const before = rows(root).length;
    E2ETrace.asynchronous(
      E2ETrace.begin("program", [], {}, "origin", root),
      child as unknown as childProcess.ChildProcess,
    );
    play(child);
    assert.deepEqual(child.eventNames(), [], "a closed child is let go");
    return rows(root)
      .slice(before + 1)
      .map(({ event, pid: observed, data }) => {
        const { writerRuntime: _, origin: __, ...rest } = data;
        return [event, observed, rest];
      });
  };
  assert.deepEqual(
    events(main, 7, (child) => {
      child.emit("spawn");
      child.emit("exit", 3, null);
      child.emit("close", 3, null);
    }),
    [
      ["process-start", 7, { started: true }],
      ["process-exit", 7, { status: 3, signal: null, exitObserved: true }],
      ["process-close", 7, { status: 3, signal: null }],
    ],
  );
  assert.deepEqual(
    events(main, undefined, (child) => {
      assert.throws(
        () => child.emit("error", absent),
        absent,
        "the observer does not handle the error",
      );
      child.emit("close", -2, null);
    }),
    [
      [
        "process-result",
        null,
        {
          started: false,
          outcome: "async-error",
          error: { name: error.name, message: error.message },
        },
      ],
      ["process-close", null, { status: -2, signal: null }],
    ],
  );

  const closed = folder("closed");
  const token = E2ETrace.begin("program", [], {}, "origin", closed)!;
  const [opened] = rows(closed);
  fs.mkdirSync(
    path.join(
      closed,
      `${process.pid}-${opened!.instance}-${token.invocation}-stdout.bin`,
    ),
  );
  E2ETrace.result(token, returns({ stdout: Buffer.from("lost") }));
  const last = rows(closed);
  assert.deepEqual(
    last.map(({ event, data }) => [event, data.outcome]),
    [
      ["process-attempt", undefined],
      ["integrity-failure", "payload-io-failed"],
    ],
  );
  observe(closed, returns({ stdout: "later" }));
  assert.equal(E2ETrace.begin("program", [], {}, "origin", closed), undefined);
  assert.deepEqual(rows(closed), last);

  const first = folder("first");
  const second = folder("second");
  const pending = E2ETrace.begin("program", [], {}, "origin", first);
  observe(second, returns({}));
  E2ETrace.result(pending, returns({}));
  for (const root of [first, second]) {
    const own = rows(root);
    assert.deepEqual(
      own.map(({ event }) => event),
      ["process-attempt", "process-result"],
    );
    assert.equal(own[0]!.invocation, own[1]!.invocation);
  }
  assert.equal(
    new Set([main, closed, first, second].map((root) => rows(root)[0]!.instance))
      .size,
    4,
  );

  assert.equal(E2ETrace.begin("program", [], {}, "origin", ""), undefined);
  assert.equal(
    E2ETrace.begin("program", [], {}, "origin", "relative"),
    undefined,
  );
  E2ETrace.result(undefined, returns({}));
}
