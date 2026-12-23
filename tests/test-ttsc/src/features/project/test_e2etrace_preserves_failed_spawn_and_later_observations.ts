import assert from "node:assert/strict";
import type { SpawnSyncReturns } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { E2ETrace } from "../../../../../packages/ttsc/src/internal/E2ETrace";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/** One line of a trace. */
interface IRow {
  argv: string[];
  cwd: string | null;
  data: Record<string, unknown>;
  event: string;
  instance: string;
  invocation: string;
  pid: number | null;
  sequence: number;
  writerPid: number;
}

/**
 * Verifies a trace keeps what every kind of command result said, never changes
 * the result, and closes for good only after its own files failed.
 *
 * A failed start returns no streams. Treating that as a broken trace silenced
 * every later observation, so the one command worth reading was the last.
 *
 * 1. Observe a result of every kind under one root and compare each record.
 * 2. Occupy the name of the next payload file; the trace reports it and stops.
 * 3. Select other roots; each starts anew, and an attempt ends where it began.
 *
 * @evidence contracts/testing.md#behavioral-verification The production tracer writes real files, and the records are read back.
 * @evidence contracts/testing.md#independent-expectations Each result is an authored value in the shape Node documents for `spawnSync`, and the expected record is written beside it.
 * @evidence contracts/testing.md#distinguishing-cases A failed start with absent streams, texts, bytes, ignored and empty streams, a nonzero status, a signal, an occupied payload name, a relative root, a disabled trace and two roots at once.
 * @evidence contracts/testing.md#execution-ownership A unit over private folders; the observed operations return authored results, so no process starts. Every call names its root, so the trace of the running suite is untouched.
 */
export function test_e2etrace_preserves_failed_spawn_and_later_observations(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-trace-"));
  const folder = (name: string): string => {
    const directory = path.join(root, name);
    fs.mkdirSync(directory);
    return directory;
  };
  const rowsOf = (directory: string): IRow[] =>
    fs
      .readdirSync(directory)
      .filter((name) => name.endsWith(".jsonl"))
      .flatMap((name) =>
        fs
          .readFileSync(path.join(directory, name), "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as IRow),
      );
  const returned = (
    changes: Partial<Record<keyof SpawnSyncReturns<string>, unknown>>,
  ) =>
    ({
      output: [],
      pid: 42,
      signal: null,
      status: 0,
      stderr: "",
      stdout: "",
      ...changes,
    }) as unknown as SpawnSyncReturns<string | Buffer>;
  const failure = {
    code: "ENOENT",
    errno: -2,
    message: "spawnSync absent ENOENT",
    name: "Error",
    syscall: "spawnSync absent",
  };
  const absent = {
    error: Object.assign(new Error(failure.message), {
      code: failure.code,
      errno: failure.errno,
      syscall: failure.syscall,
    }),
    pid: 0,
    status: null,
    stderr: undefined,
    stdout: undefined,
  };
  const text = (value: string) => ({
    representation: "returned-string",
    text: value,
  });

  // 1. Every kind of result, each after a failed start.
  const trace = folder("trace");
  const ended = {
    error: null,
    exitObserved: true,
    signal: null,
    started: true,
  };
  const rows: [
    name: string,
    result: ReturnType<typeof returned>,
    record: Record<string, unknown>,
    streams?: [stdout: Buffer, stderr: Buffer],
  ][] = [
    [
      "failed start",
      returned(absent),
      {
        error: failure,
        exitObserved: false,
        signal: null,
        started: false,
        status: null,
        stderr: null,
        stdout: null,
      },
    ],
    [
      "texts",
      returned({ stderr: "err", stdout: "out" }),
      { ...ended, status: 0, stderr: text("err"), stdout: text("out") },
    ],
    [
      "bytes",
      returned({ stderr: Buffer.from([0xff]), stdout: Buffer.from("out") }),
      { ...ended, status: 0 },
      [Buffer.from("out"), Buffer.from([0xff])],
    ],
    [
      "ignored streams",
      returned({ stderr: null, stdout: null }),
      { ...ended, status: 0, stderr: null, stdout: null },
    ],
    [
      "empty bytes",
      returned({ stderr: Buffer.alloc(0), stdout: Buffer.alloc(0) }),
      { ...ended, status: 0 },
      [Buffer.alloc(0), Buffer.alloc(0)],
    ],
    [
      "nonzero status",
      returned({ status: 7 }),
      { ...ended, status: 7, stderr: text(""), stdout: text("") },
    ],
    [
      "signal",
      returned({ signal: "SIGKILL", status: null }),
      {
        ...ended,
        signal: "SIGKILL",
        status: null,
        stderr: text(""),
        stdout: text(""),
      },
    ],
  ];
  const ledger = new TestFailureLedger();
  for (const [index, [name, result, record, streams]] of rows.entries())
    ledger.row(name, () => {
      const before = rowsOf(trace).length;
      const actual = E2ETrace.synchronous(
        "program",
        ["argument"],
        { cwd: root },
        name,
        () => result,
        trace,
      );
      assert.equal(actual, result, "the caller's own result");
      const written = rowsOf(trace).slice(before);
      assert.deepEqual(
        written.map(({ event }) => event),
        ["process-attempt", "process-result"],
      );
      const [attempt, end] = written as [IRow, IRow];
      assert.equal(attempt.invocation, end.invocation);
      for (const row of [attempt, end]) {
        assert.deepEqual(row.argv, ["program", "argument"]);
        assert.equal(row.cwd, root);
        assert.equal(row.writerPid, process.pid);
      }
      assert.deepEqual(
        [attempt.sequence, end.sequence],
        [2 * index + 1, 2 * index + 2],
      );
      assert.deepEqual([attempt.pid, end.pid], [null, result.pid || null]);
      const { stderr, stdout, writerRuntime, ...data } = end.data;
      const { stderr: err, stdout: out, ...expected } = record;
      assert.equal(writerRuntime, process.version);
      assert.deepEqual(data, { ...expected, origin: name });
      if (streams === undefined) assert.deepEqual([stdout, stderr], [out, err]);
      else
        for (const [at, stream] of [stdout, stderr].entries()) {
          const { bytes, path: file } = stream as {
            bytes: number;
            path: string;
          };
          const content = fs.readFileSync(path.join(trace, file));
          assert.deepEqual(content, streams[at]);
          assert.equal(bytes, content.length);
        }
    });
  ledger.throwIfFailed("a kind of result was recorded wrong");

  // 2. The trace's own failure is final for its root.
  const token = E2ETrace.begin("program", [], {}, "payload", trace);
  assert.ok(token);
  const last = rowsOf(trace).at(-1)!;
  assert.equal(last.cwd, null, "an inherited folder is not guessed");
  fs.mkdirSync(
    path.join(
      trace,
      `${process.pid}-${last.instance}-${token.invocation}-stdout.bin`,
    ),
  );
  E2ETrace.result(token, returned({ stdout: Buffer.from("lost") }));
  const closed = rowsOf(trace);
  assert.deepEqual(
    [closed.at(-1)!.event, closed.at(-1)!.data.outcome],
    ["integrity-failure", "payload-io-failed"],
  );
  const later = returned({ stdout: "later" });
  assert.equal(
    E2ETrace.synchronous("program", [], {}, "later", () => later, trace),
    later,
  );
  assert.deepEqual(rowsOf(trace), closed);

  // 3. Other roots.
  const [second, third] = [folder("second"), folder("third")];
  const opened = E2ETrace.begin("program", [], {}, "switch", second);
  E2ETrace.synchronous("program", [], {}, "other", () => later, third);
  E2ETrace.result(opened, later);
  assert.deepEqual(
    rowsOf(second).map(({ event }) => event),
    ["process-attempt", "process-result"],
  );
  assert.deepEqual(
    rowsOf(third).map(({ data }) => data.origin),
    ["other", "other"],
  );
  const every = [...closed, ...rowsOf(second), ...rowsOf(third)];
  assert.equal(new Set(every.map((row) => row.instance)).size, 3);
  assert.deepEqual(
    ["", "relative"].map((unselected) =>
      E2ETrace.begin("program", [], {}, "off", unselected),
    ),
    [undefined, undefined],
  );
  const thrown = new Error("operation");
  assert.throws(
    () =>
      E2ETrace.synchronous(
        "program",
        [],
        {},
        "throws",
        () => {
          throw thrown;
        },
        third,
      ),
    (error) => error === thrown,
  );
  assert.equal(rowsOf(third).at(-1)!.event, "process-attempt");
}
