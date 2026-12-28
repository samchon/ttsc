import assert from "node:assert/strict";
import type { ChildProcess, SpawnSyncReturns } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { Worker, parentPort, workerData } from "node:worker_threads";

import { E2ETrace } from "../../../../../packages/ttsc/src/internal/E2ETrace";
import { runtimeExecutableIdentity } from "../../../../../packages/ttsc/src/internal/runtimeExecutableIdentity";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/** What a line of a trace says beside the identity of its writer. */
interface IRow {
  data: Record<string, unknown>;
  event: string;
  invocation: string;
  pid: number | null;
}

/** The row that a thread runs over the trace its environment selects. */
interface IOrder {
  /** URL of this module, by which the thread knows that the order is its own. */
  unit: string;

  name: string;
  root: string;

  /** The identity of the program as it is without a trace. */
  plain: string | undefined;
}

/**
 * Verifies the observers of phases, source preparations and running children
 * record what their owner saw, and never change what the owner does.
 *
 * The product calls these observers on its ordinary path. One that threw or
 * kept a listener would break a user's command for the sake of a measurement.
 *
 * 1. Without a trace, and with a root that is no absolute path, nothing happens.
 * 2. Record a phase, a cleanup, a consumed source, a failed build, a child from
 *    its start to its close, and an executable read for its identity.
 * 3. Observe an unreadable value, a payload over its limit and a removed folder.
 *    The owner notices nothing and that trace takes nothing more.
 *
 * @evidence contracts/testing.md#behavioral-verification The production observers write real files that are read back, and the child's own listeners are counted.
 * @evidence contracts/testing.md#independent-expectations Every recorded value is authored here. The code units of the source and the digest of `abc` are literals.
 * @evidence contracts/testing.md#distinguishing-cases No trace, a relative root, each kind of observer, an unpaired surrogate, an unhandled child error, a file, a folder and no file as executable, unreadable values, bytes, text and source over the limit, and a folder removed meanwhile.
 * @evidence contracts/testing.md#execution-ownership A unit over private folders. The child is an event emitter, so no process starts. An observer that finds its trace in the environment runs in a thread started with that value.
 */
export async function test_e2etrace_observers_record_their_phases_and_change_nothing(): Promise<void> {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-observers-"));
  let folders = 0;
  const folder = (): string => {
    const directory = path.join(root, `trace-${++folders}`);
    fs.mkdirSync(directory);
    return directory;
  };
  const file = path.join(root, "program");
  fs.writeFileSync(file, "abc");
  const plain = runtimeExecutableIdentity(file, undefined, false);
  const ledger = new TestFailureLedger();
  const observe = (name: string, selected?: string): Promise<void> =>
    ledger.rowAsync(name, () =>
      observeInThread({ unit: import.meta.url, name, root, plain }, selected),
    );

  // 1. No trace.
  await Promise.all([
    observe("no trace"),
    observe("an empty root", ""),
    observe("a relative root", "relative"),
  ]);
  ledger.row("nothing written without a trace", () => {
    assert.deepEqual(fs.readdirSync(root), ["program"]);
    assert.equal(fs.existsSync("relative"), false);
  });

  // 2. and 3. for the observers that read the environment.
  await Promise.all(
    Object.keys(SELECTED).map((name) => observe(name, folder())),
  );

  // 2. and 3. for the observers that are told their trace.
  ledger.row("a child", () => {
    const trace = folder();
    const child = childOf(42);
    const token = E2ETrace.begin("program", ["x"], {}, "owner", trace);
    E2ETrace.asynchronous(token, child);
    child.emit("spawn");
    const failure = new Error("lost");
    assert.throws(
      () => child.emit("error", failure),
      (error) => error === failure,
      "an unhandled error stays unhandled",
    );
    child.emit("exit", null, "SIGTERM");
    child.emit("close", null, "SIGTERM");
    assert.deepEqual(child.eventNames(), []);
    const origin = "owner";
    assert.deepEqual(recorded(trace).slice(1), [
      ["process-start", { origin, started: true }],
      [
        "process-result",
        {
          error: { message: "lost", name: "Error" },
          origin,
          outcome: "async-error",
          started: true,
        },
      ],
      [
        "process-exit",
        { exitObserved: true, origin, signal: "SIGTERM", status: null },
      ],
      ["process-close", { origin, signal: "SIGTERM", status: null }],
    ]);
    assert.deepEqual(
      rowsOf(trace).map(({ pid }) => pid),
      [null, 42, 42, 42, 42],
    );
  });
  const returned = (stdout: string | Buffer) =>
    ({
      output: [],
      pid: 42,
      signal: null,
      status: 0,
      stderr: "",
      stdout,
    }) as SpawnSyncReturns<string | Buffer>;
  const told: [
    name: string,
    observe: (trace: string) => void,
    reason?: string,
  ][] = [
    [
      "unreadable options",
      (trace) =>
        assert.equal(
          E2ETrace.begin("program", [], unreadable("cwd", {}), "x", trace),
          undefined,
        ),
    ],
    [
      "an unreadable result",
      (trace) =>
        E2ETrace.result(begin(trace), unreadable("error", returned(""))),
    ],
    [
      "an unreadable child",
      (trace) => {
        const child = unreadable("pid", new EventEmitter());
        E2ETrace.asynchronous(begin(trace), child as unknown as ChildProcess);
        child.emit("spawn");
      },
    ],
    [
      "bytes over the limit",
      (trace) =>
        E2ETrace.result(begin(trace), returned(Buffer.alloc(LIMIT + 1))),
      "payload-budget-exceeded",
    ],
    [
      "a text over the limit",
      (trace) => E2ETrace.result(begin(trace), returned("a".repeat(LIMIT + 1))),
      "payload-budget-exceeded",
    ],
    [
      "a removed folder",
      (trace) => {
        const token = begin(trace);
        fs.rmSync(trace, { recursive: true });
        E2ETrace.result(token, returned(""));
        assert.equal(fs.existsSync(trace), false);
        fs.mkdirSync(trace);
      },
    ],
  ];
  for (const [name, breaking, reason] of told)
    ledger.row(name, () => endsItsTraceAlone(folder(), breaking, reason));
  ledger.throwIfFailed("an observer recorded something else or interfered");
}

const LIMIT = 64 * 1024 * 1024;

const begin = (trace: string) =>
  E2ETrace.begin("program", [], {}, "owner", trace);

const childOf = (pid: number): ChildProcess =>
  Object.assign(new EventEmitter(), { pid }) as unknown as ChildProcess;

const unreadable = <T extends object>(name: string, rest: T): T =>
  Object.defineProperty(rest, name, {
    enumerable: true,
    get: () => {
      throw new Error("unreadable");
    },
  });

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

/** The events of one trace without the runtime that every line names. */
const recorded = (directory: string) =>
  rowsOf(directory).map(({ data, event }) => {
    const { writerRuntime, ...rest } = data;
    assert.equal(writerRuntime, process.version);
    return [event, rest] as const;
  });

/** Whatever breaks the trace ends that trace alone. */
const endsItsTraceAlone = (
  trace: string,
  breaking: (trace: string) => void,
  reason?: string,
): void => {
  breaking(trace);
  const rows = rowsOf(trace);
  assert.deepEqual(
    rows
      .filter(({ event }) => event === "integrity-failure")
      .map(({ data }) => data.outcome),
    reason === undefined ? [] : [reason],
  );
  assert.equal(begin(trace), undefined, "this trace takes nothing more");
  assert.deepEqual(rowsOf(trace), rows);
  const another = `${trace}-another`;
  fs.mkdirSync(another);
  assert.ok(begin(another), "another trace starts anew");
};

const observesNothing = (): void => {
  assert.equal(E2ETrace.runtimeCleanup("/run", "/cache"), undefined);
  E2ETrace.capabilityResolution("lookup", {});
  E2ETrace.watchShutdown("close-start", {});
  E2ETrace.runtimePreparation("source", "a.ts", "module", "owner");
  const child = childOf(1);
  E2ETrace.asynchronous(E2ETrace.begin("program", [], {}, "owner"), child);
  assert.deepEqual(child.eventNames(), []);
};

/** The rows of a thread whose environment selects no trace. */
const UNSELECTED: Record<string, () => void> = {
  "no trace": observesNothing,
  "an empty root": observesNothing,
  "a relative root": observesNothing,
};

/** The rows of a thread whose environment selects the trace. */
const SELECTED: Record<string, (trace: string, order: IOrder) => void> = {
  phases: (trace) => {
    E2ETrace.capabilityResolution("lookup", { held: true });
    E2ETrace.watchShutdown("ack-send", { stopId: 3 });
    assert.deepEqual(recorded(trace), [
      [
        "capability-resolution",
        { held: true, origin: "ttsc-capability-resolution", phase: "lookup" },
      ],
      [
        "watch-shutdown-phase",
        { origin: "ttsc-watch-shutdown", phase: "ack-send", stopId: 3 },
      ],
    ]);
    assert.deepEqual(
      rowsOf(trace).map(({ pid }) => pid),
      [process.pid, process.pid],
    );
  },
  "a cleanup": (trace) => {
    const observe = E2ETrace.runtimeCleanup("/run", "/cache");
    assert.ok(observe);
    observe("removed", "ended");
    observe(
      "failed",
      "unknown",
      Object.assign(new Error("busy"), { code: "EBUSY" }),
      { record: "/run/owner", result: "remote" },
    );
    E2ETrace.runtimeCleanup("/other", "/cache", "runtime-clean-selection");
    const own = {
      directory: "/run",
      origin: "ttsx-runtime-cleanup",
      runtimeCacheDir: "/cache",
    };
    assert.deepEqual(recorded(trace), [
      ["runtime-cleanup", { ...own, phase: "attempt" }],
      ["runtime-cleanup", { ...own, ownership: "ended", phase: "removed" }],
      [
        "runtime-cleanup",
        {
          ...own,
          errorCode: "EBUSY",
          errorMessage: "busy",
          errorName: "Error",
          ownerObservation: { record: "/run/owner", result: "remote" },
          ownership: "unknown",
          phase: "failed",
        },
      ],
      [
        "runtime-cleanup",
        {
          directory: "/other",
          origin: "runtime-clean-selection",
          phase: "attempt",
          runtimeCacheDir: "/cache",
        },
      ],
    ]);
    const invocations = rowsOf(trace).map((row) => row.invocation);
    assert.equal(new Set(invocations.slice(0, 3)).size, 1);
    assert.notEqual(invocations[3], invocations[0]);
  },
  "a source and a failed build": (trace) => {
    const emitAttribution = { moduleOptions: null, selectedTsconfig: "/t" };
    E2ETrace.runtimePreparation("a\ud800", "/a.ts", "module", "loader");
    E2ETrace.runtimePreparation("", "/b.ts", "commonjs", "loader", {
      ...emitAttribution,
      nativeBuildFailure: { status: 2, stderr: "err", stdout: "" },
    });
    const [source, failure] = recorded(trace);
    const { source: payload, ...prepared } = source![1];
    assert.equal(source![0], "runtime-source-preparation");
    assert.deepEqual(prepared, {
      emitAttribution: null,
      filename: "/a.ts",
      origin: "loader",
      representation: "consumed-javascript-string",
      selectedFormat: "module",
      sourceCodeUnits: 2,
      sourceEncoding: "utf16le",
    });
    const { bytes, path: name } = payload as { bytes: number; path: string };
    assert.equal(bytes, 4);
    assert.deepEqual(
      [...fs.readFileSync(path.join(trace, name))],
      [0x61, 0x00, 0x00, 0xd8],
    );
    const text = (value: string) => ({
      representation: "returned-string",
      text: value,
    });
    assert.deepEqual(failure, [
      "runtime-source-preparation-failed",
      {
        emitAttribution,
        filename: "/b.ts",
        origin: "loader",
        representation: "returned-build-envelope-without-project-emit",
        selectedFormat: "commonjs",
        status: 2,
        stderr: text("err"),
        stdout: text(""),
      },
    ]);
  },
  "an executable read for its identity": (trace, { plain, root }) => {
    const file = path.join(root, "program");
    assert.equal(runtimeExecutableIdentity(file, undefined, false), plain);
    assert.equal(runtimeExecutableIdentity(root), undefined);
    assert.equal(runtimeExecutableIdentity(path.join(root, "no")), undefined);
    const rows = rowsOf(trace).map(({ data }) => data);
    const identity = "runtime-executable-identity";
    assert.deepEqual(
      rows.map(({ phase }) => phase),
      [
        `${identity}-opened`,
        `${identity}-observed`,
        `${identity}-closed`,
        `${identity}-unavailable`,
        `${identity}-unavailable`,
      ],
    );
    const [opened, observed, closed, irregular, missing] = rows as [
      Record<string, unknown>,
      Record<string, unknown>,
      Record<string, unknown>,
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    assert.equal(
      observed.digest,
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    assert.deepEqual(
      { ...closed, phase: undefined },
      { ...opened, phase: undefined },
      "the same descriptor is closed",
    );
    assert.deepEqual(
      [irregular, missing].map(({ reason, runtime, stage }) => [
        runtime,
        stage,
        reason,
      ]),
      [
        [root, "physical-stat", "not-regular"],
        [path.join(root, "no"), "lexical-stat", "filesystem-error"],
      ],
    );
  },
  "an unreadable decision": (trace) =>
    endsItsTraceAlone(trace, () =>
      E2ETrace.capabilityResolution("lookup", unreadable("held", {})),
    ),
  "an unreadable shutdown": (trace) =>
    endsItsTraceAlone(trace, () =>
      E2ETrace.watchShutdown("close-start", unreadable("stopId", {})),
    ),
  "an unreadable cleanup error": (trace) =>
    endsItsTraceAlone(trace, () =>
      E2ETrace.runtimeCleanup("/run", "/cache")!(
        "failed",
        "unknown",
        unreadable("name", {}),
      ),
    ),
  "an unreadable attribution": (trace) =>
    endsItsTraceAlone(trace, () =>
      E2ETrace.runtimePreparation(
        "source",
        "/a.ts",
        "module",
        "loader",
        unreadable("nativeBuildFailure", { moduleOptions: null }),
      ),
    ),
  "a source over the limit": (trace) =>
    endsItsTraceAlone(
      trace,
      () =>
        E2ETrace.runtimePreparation(
          "a".repeat(LIMIT / 2 + 1),
          "/a.ts",
          "module",
          "loader",
        ),
      "payload-budget-exceeded",
    ),
};

/** Run one row in a thread whose environment selects the trace, if any. */
async function observeInThread(
  order: IOrder,
  selected: string | undefined,
): Promise<void> {
  const { TTSC_E2E_TRACE: _inherited, ...env } = process.env;
  if (selected !== undefined) env.TTSC_E2E_TRACE = selected;
  const thread = new Worker(new URL(import.meta.url), {
    env,
    workerData: order,
  });
  let completed = false;
  let failure: unknown;
  thread.once("message", (message) => {
    completed = message === order.name;
  });
  thread.once("error", (error) => {
    failure = error;
  });
  const code = await new Promise<number>((resolve) =>
    thread.once("exit", resolve),
  );
  if (failure !== undefined) throw failure;
  assert.equal(code, 0);
  assert.ok(completed, "the assertions of the thread did not complete");
}

const order = workerData as Partial<IOrder> | null | undefined;
if (order?.unit === import.meta.url) {
  const { name } = order as IOrder;
  const selected = SELECTED[name];
  if (selected === undefined) UNSELECTED[name]!();
  else selected(process.env.TTSC_E2E_TRACE!, order as IOrder);
  parentPort!.postMessage(name);
}
