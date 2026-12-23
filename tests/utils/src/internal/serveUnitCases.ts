import path from "node:path";
import { pathToFileURL } from "node:url";
import { inspect } from "node:util";

import type { UnitWorkerPool } from "./UnitWorkerPool";

/**
 * Run the case files a pool names until it closes the pipe.
 *
 * Commands and reports are JSON lines. The next command is read with a blocking
 * read, so between two cases the worker holds no handle of its own: a case
 * whose promise never settles drains the event loop and ends the process, which
 * the pool reports as that case's failure.
 *
 * A refused case can wait without end for what was refused, inside a product
 * that caught the error. It gets one grace period to settle, and then fails.
 *
 * A deed can also be refused after its case was reported, in a timer the case
 * left. Its report cannot be taken back, so the worker fails instead, by name
 * and once its files are done.
 *
 * @param host The worker's pipe, process and unit guard.
 * @returns Whether the worker may exit normally. After `false` an abandoned
 *   case is still running, so the process has to be ended.
 * @evidence contracts/common.md#principled-implementation Each command yields one entry report before the import and one settlement after the restored state, so an early end belongs to exactly one file. The import and every case end with one more turn of the event loop, and only then their refused deeds are read; one refused later fails the worker.
 * @evidence contracts/common.md#clear-and-simple-design The loop, framing and outcome of a case live here; reaching the real process belongs to unitWorker, and scheduling to UnitWorkerPool.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An import failure, a missing callable, a left exit code and a refused deed are failures of their own, and no outcome is replaced or retried.
 * @evidence contracts/common.md#meaningful-documentation The paragraph states the protocol and why the read blocks.
 * @evidence contracts/portability.md#os-neutral-implementation A closed pipe is an empty read on POSIX and an error on Windows, and both end the loop. Case files keep native paths until they become module URLs.
 * @evidence contracts/performance.md#efficient-algorithms Work is linear in the received bytes, the cases and the environment names.
 * @evidence contracts/performance.md#reuse-equivalent-work Modules a case loaded stay loaded for the next file of the same worker; outcomes are never reused.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Only the unread rest of the pipe and one line per kind of late deed are kept between cases; the host owns the pipe.
 */
export async function serveUnitCases(host: IHost): Promise<boolean> {
  const { state } = host;
  const send = (report: UnitWorkerPool.Report): void => {
    let bytes = Buffer.from(JSON.stringify(report) + "\n");
    while (bytes.length) bytes = bytes.subarray(host.write(bytes));
  };
  const receive = createReceiver(host);
  // Every case starts with the environment the worker started with.
  const environment = { ...state.env };
  const late = new Set<string>();
  let serving = true;
  const failWorker = (message: string): void => {
    host.print(message);
    state.exitCode = 1;
  };
  const refusedLate = (message: string): void => {
    if (late.has(message)) return;
    late.add(message);
    // The exit code of a worker that still serves is read as the open case's.
    if (!serving) failWorker(message);
  };
  const finish = (): void => {
    serving = false;
    for (const message of late) failWorker(message);
  };
  for (let file = receive(); file !== undefined; file = receive()) {
    send({ type: "entered" });
    const directory = state.cwd();
    const { results, abandoned } = await runFile(host, file, refusedLate);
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
    if (abandoned) {
      finish();
      return false;
    }
  }
  finish();
  return true;
}

/**
 * Import one file and invoke each test it exports, in the order of names. An
 * abandoned test ends the file.
 */
async function runFile(
  host: IHost,
  file: string,
  refusedLate: (message: string) => void,
): Promise<{ results: UnitWorkerPool.IResult[]; abandoned: boolean }> {
  const { pid, trace } = host;
  /** Open a case, and hand over what is refused once it was `close`d. */
  const open = (name: string, onRefused?: () => void) => {
    let reported = false;
    const refusals: () => readonly string[] = host.enterCase(name, () => {
      if (!reported) onRefused?.();
      else
        refusedLate(`${name} tried to ${refusals().at(-1)} after it had ended`);
    });
    return { close: () => void (reported = true), refusals };
  };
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
  const loading = open(expected);
  recordImport("started");
  const imported = host.now();
  try {
    exports = await throughLastTurn(() => import(moduleUrl));
    requireNoRefusal(loading.refusals());
  } catch (error) {
    recordImport("threw", error ?? "undefined");
    return {
      results: [fail(host, expected, `Test import failed: ${file}`, error)],
      abandoned: false,
    };
  } finally {
    loading.close();
  }
  recordImport("returned");
  // A case's own time starts after its import, so a slow one is named here.
  const elapsed = host.now() - imported;
  if (elapsed >= SLOW_IMPORT_MS)
    host.print(`  … ${expected} took ${elapsed.toLocaleString()} ms to import`);
  if (typeof exports[expected] !== "function")
    return {
      results: [
        fail(host, expected, `Missing callable export ${expected} in ${file}`),
      ],
      abandoned: false,
    };

  const results: UnitWorkerPool.IResult[] = [];
  let abandoned = false;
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
    let announce!: () => void;
    const refused = new Promise<void>((resolve) => (announce = resolve));
    const { close, refusals } = open(name, announce);
    let ended = false;
    const overdue = refused.then(host.grace).then(() => {
      if (ended) return;
      abandoned = true;
      throw new Error(
        `The case did not end after it tried to ${refusals().join(", ")}`,
      );
    });
    const started = Date.now();
    try {
      const result = await throughLastTurn(async () => {
        try {
          return await Promise.race([run(), overdue]);
        } finally {
          // The turn after it must not turn a settled case into an overdue one.
          ended = true;
        }
      });
      const skipped = result === false;
      requireNoRefusal(refusals());
      recordResult(skipped ? "skipped" : "returned");
      results.push({
        name,
        status: skipped ? "skipped" : "returned",
        milliseconds: Date.now() - started,
      });
    } catch (error) {
      recordResult("threw");
      results.push({
        ...fail(host, name, `Test failed: ${name} (${file})`, error),
        milliseconds: Date.now() - started,
      });
    } finally {
      close();
    }
    if (abandoned) break;
  }
  return { results, abandoned };
}

/**
 * Settle as `work` does, but one turn of the event loop later.
 *
 * What the work left for that turn still belongs to it: a refused deed is
 * collected before the next case opens, and a rejection nobody handled ends the
 * process inside its own case.
 */
async function throughLastTurn<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } finally {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** The product may have caught the refusal; the case still fails. */
function requireNoRefusal(refusals: readonly string[]): void {
  if (refusals.length)
    throw new Error(`The case tried to ${refusals.join(", ")}`);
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

/** Read the next file name; `undefined` once the pool closed the pipe. */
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
  /** Milliseconds of a clock, to measure imports. */
  now(): number;
  /**
   * Open a case for the unit guard; the result lists what it refused, and
   * `onRefused` hears of each refusal as it happens, also after the case.
   */
  enterCase(name: string, onRefused?: () => void): () => readonly string[];
  /** Resolves once a refused case had its time to settle. */
  grace(): Promise<void>;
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
