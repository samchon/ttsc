import path from "node:path";
import { pathToFileURL } from "node:url";
import { inspect } from "node:util";

import type { UnitWorkerPool } from "./UnitWorkerPool";
import { writeUnitReport } from "./writeUnitReport";

/**
 * Run the case files a pool names until it names none or closes the pipe.
 *
 * Commands and reports are JSON lines. The next command is read with a blocking
 * read, so between two cases the worker holds no handle of its own: a case
 * whose promise never settles drains the event loop and ends the process, which
 * the pool reports as that case's failure.
 *
 * A refused deed is reported as it happens, with the case that caused it, also
 * after that case or the last file. The pool judges it and holds every limit,
 * because a case can block this thread and every timer in it.
 *
 * @param host The worker's pipe, process and unit guard.
 * @evidence contracts/common.md#principled-implementation Each command yields one settlement after the restored state, so a file without one has not finished. A deed is reported before the error reaches the case, so nothing the case does later can lose it.
 * @evidence contracts/common.md#clear-and-simple-design The loop and the outcome of a case live here; the form of a report belongs to writeUnitReport, reaching the real process belongs to unitWorker, and scheduling, limits and refused deeds to UnitWorkerPool.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An import failure, a missing callable and a left exit code are failures of their own, and no outcome is replaced or retried.
 * @evidence contracts/common.md#meaningful-documentation The paragraphs state the protocol, why the read blocks and why nothing is judged or limited here.
 * @evidence contracts/portability.md#os-neutral-implementation A closed pipe is an empty read on POSIX and an error on Windows, and both end the loop. Case files keep native paths until they become module URLs.
 * @evidence contracts/performance.md#efficient-algorithms Work is linear in the received bytes, the cases and the environment names.
 * @evidence contracts/performance.md#reuse-equivalent-work Modules a case loaded stay loaded for the next file of the same worker; outcomes are never reused.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Only the unread rest of the pipe is kept between cases; the host owns the pipe.
 */
export async function serveUnitCases(host: IHost): Promise<void> {
  const { state } = host;
  const send = (report: UnitWorkerPool.Report): void =>
    writeUnitReport(host.write, report);
  const receive = createReceiver(host);
  // Every case starts with the environment the worker started with.
  const environment = { ...state.env };
  for (let file = receive(); file !== undefined; file = receive()) {
    const current = file;
    const directory = state.cwd();
    const results = await runFile(host, file, (name) =>
      host.enterCase(name, (deed, stack) =>
        send({ type: "refused", by: { file: current, name }, deed, stack }),
      ),
    );
    // Node ends the process for a rejection nobody handled once the promises
    // have settled, and the next blocking read must not come before that.
    await new Promise((resolve) => setImmediate(resolve));
    restore(state, environment, directory);
    if (state.exitCode) {
      results.push(
        fail(
          host,
          path.basename(file, ".ts"),
          `Test left process.exitCode ${state.exitCode}: ${file}`,
        ),
      );
      state.exitCode = undefined;
    }
    send({ type: "settled", results });
  }
}

/** Import one file and invoke each test it exports, in the order of names. */
async function runFile(
  host: IHost,
  file: string,
  enter: (name: string) => void,
): Promise<UnitWorkerPool.IResult[]> {
  const { pid, trace } = host;
  const expected = path.basename(file, ".ts");
  const moduleUrl = pathToFileURL(file).href;
  const importing = trace.begin();
  const recordImport = (phase: string, error?: unknown): void =>
    trace.record("test-import", importing, {
      pid,
      data: {
        writerRuntime: process.version,
        file,
        moduleUrl,
        phase,
        ...(error === undefined ? {} : { error: String(error) }),
      },
    });
  let exports: Record<string, unknown>;
  enter(expected);
  recordImport("started");
  const imported = host.now();
  try {
    exports = await import(moduleUrl);
  } catch (error) {
    recordImport("threw", error ?? "undefined");
    return [fail(host, expected, `Test import failed: ${file}`, error)];
  }
  recordImport("returned");
  // A case's own time starts after its import, so a slow one is named here.
  const elapsed = host.now() - imported;
  if (elapsed >= SLOW_IMPORT_MS)
    host.print(`  … ${expected} took ${elapsed.toLocaleString()} ms to import`);
  if (typeof exports[expected] !== "function")
    return [
      fail(host, expected, `Missing callable export ${expected} in ${file}`),
    ];

  const results: UnitWorkerPool.IResult[] = [];
  for (const [name, run] of Object.entries(exports)) {
    if (!name.startsWith("test_") || typeof run !== "function") continue;
    const data = { writerRuntime: process.version, file, name };
    const invocation = trace.begin();
    trace.record("test-invocation", invocation, { pid, data });
    const recordResult = (outcome: string): void =>
      trace.record("test-result", invocation, {
        pid,
        data: { ...data, outcome, assertionCoverageCertified: false },
      });
    enter(name);
    const started = host.now();
    try {
      const skipped = (await run()) === false;
      recordResult(skipped ? "skipped" : "returned");
      results.push({
        name,
        status: skipped ? "skipped" : "returned",
        milliseconds: host.now() - started,
      });
    } catch (error) {
      recordResult("threw");
      results.push({
        ...fail(host, name, `Test failed: ${name} (${file})`, error),
        milliseconds: host.now() - started,
      });
    }
  }
  return results;
}

/** Print a failure with every nested cause, and return its result. */
function fail(
  host: IHost,
  name: string,
  message: string,
  cause?: unknown,
): UnitWorkerPool.IResult {
  host.print(inspect(new Error(message, { cause }), { depth: null }));
  return { name, status: "failed", milliseconds: 0 };
}

/**
 * Give the next case the environment and folder this one started with.
 *
 * Which cases share a worker depends on timing, so a change one of them leaves
 * behind would fail another only sometimes.
 */
function restore(
  state: IHost["state"],
  environment: NodeJS.ProcessEnv,
  directory: string,
): void {
  // Each read asks the system, so the names are read once and compared here.
  const left = { ...state.env };
  for (const name of Object.keys(left))
    if (!(name in environment)) delete state.env[name];
  for (const [name, value] of Object.entries(environment))
    if (left[name] !== value) state.env[name] = value;
  state.chdir(directory);
}

/** Read the next file name; `undefined` once the pool has none for the worker. */
function createReceiver(host: IHost): () => string | undefined {
  let received: Buffer = Buffer.alloc(0);
  return () => {
    const chunk = Buffer.alloc(4096);
    while (!received.includes(LINE_FEED)) {
      let length: number;
      try {
        length = host.read(chunk);
      } catch (error) {
        // Windows reports a closed pipe as an error instead of an empty read.
        const { code } = error as NodeJS.ErrnoException;
        if (code === "EOF" || code === "ECONNRESET") return undefined;
        throw error;
      }
      if (length === 0) return undefined;
      received = Buffer.concat([received, chunk.subarray(0, length)]);
    }
    const end = received.indexOf(LINE_FEED);
    const line = received.toString("utf8", 0, end);
    received = received.subarray(end + 1);
    return (JSON.parse(line) as UnitWorkerPool.ICommand).file;
  };
}

const LINE_FEED = 10;
const SLOW_IMPORT_MS = 500;

/** What a worker reaches outside its own logic. */
interface IHost {
  /** Fill the buffer from the pipe, blocking; 0 once it is closed. */
  read(buffer: Buffer): number;
  /** Write the start of the bytes to the pipe and return how many. */
  write(bytes: Buffer): number;
  /** Receives each failure and each slow import as text. */
  print(text: string): void;
  /** Milliseconds of a clock, to measure imports and cases. */
  now(): number;
  /**
   * Open a case for the unit guard. `onRefused` receives each deed refused to
   * it as it happens, also after the case, and the stack that asked for it.
   */
  enterCase(
    name: string,
    onRefused: (deed: string, stack: string) => void,
  ): void;
  /** Process state that cases may change. */
  state: Pick<NodeJS.Process, "chdir" | "cwd" | "env" | "exitCode">;
  pid: number;
  trace: {
    begin(): string | undefined;
    record(
      event: string,
      invocation: string | undefined,
      fields: Record<string, unknown>,
    ): void;
  };
}
