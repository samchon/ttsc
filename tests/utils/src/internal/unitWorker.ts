/**
 * Worker process of `UnitWorkerPool`: runs the case files its parent names.
 *
 * Commands and reports travel over descriptor 3 as JSON lines. The worker reads
 * the next command with a blocking read, so between two cases it holds no
 * handle of its own: a case whose promise never settles drains the event loop
 * and ends the process, which the parent reports as that case's failure. The
 * parent's end closes the descriptor, and the worker then ends too.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { E2eProcessTrace } from "../E2eProcessTrace";
import type { UnitWorkerPool } from "./UnitWorkerPool";
import { guardUnitProcesses } from "./guardUnitProcesses";

// Cases may replace functions of the builtin modules. The protocol keeps its own.
const { readSync, writeSync } = fs;
const CHANNEL = 3;
const LINE_FEED = 10;
const LINGER_MS = 30_000;

const traceRuntime = createRequire(import.meta.url)(
  E2eProcessTrace.runtimePath,
) as { unitReceipts: ITrace } & ITrace;

const enterCase = guardUnitProcesses();

let received: Buffer = Buffer.alloc(0);
for (let unit = receive(); unit !== undefined; unit = receive()) {
  const { file } = unit;
  send({ type: "entered" });
  const environment = { ...process.env };
  const directory = process.cwd();
  const results = await runFile(unit);
  // A rejection nobody handled ends the process here, inside its own case.
  await new Promise((resolve) => setImmediate(resolve));
  restoreState(environment, directory);
  if (process.exitCode) {
    results.push(
      fail(
        path.basename(file, ".ts"),
        `Test left process.exitCode ${process.exitCode}: ${file}`,
      ),
    );
    process.exitCode = undefined;
  }
  send({ type: "settled", results });
}

// The worker ends once nothing is open. A handle a case leaked would keep it,
// and with it the whole run, alive without a word.
setTimeout(() => {
  console.error("Still open:", process.getActiveResourcesInfo().join(", "));
  process.exit(1);
}, LINGER_MS).unref();

/** Import one file and invoke each test it exports, in order. */
async function runFile({
  file,
  helper,
}: UnitWorkerPool.ICommand): Promise<UnitWorkerPool.IResult[]> {
  const trace = process.env.TTSC_UNIT_TRACE
    ? traceRuntime.unitReceipts
    : traceRuntime;
  const expected = path.basename(file, ".ts");
  const moduleUrl = pathToFileURL(file).href;
  const importing = trace.begin();
  const recordImport = (phase: string, error?: unknown): void =>
    trace.record("test-import", importing, {
      pid: process.pid,
      data: {
        writerRuntime: process.version,
        file,
        moduleUrl,
        phase,
        ...(error === undefined ? {} : { error: String(error) }),
      },
    });
  enterCase(expected, helper);
  let exports: Record<string, unknown>;
  recordImport("started");
  try {
    exports = await import(moduleUrl);
  } catch (error) {
    recordImport("threw", error ?? "undefined");
    return [fail(expected, `Test import failed: ${file}`, error)];
  }
  recordImport("returned");
  if (typeof exports[expected] !== "function")
    return [
      fail(
        expected,
        `Missing callable export ${expected} in ${file}`,
        undefined,
      ),
    ];

  const results: UnitWorkerPool.IResult[] = [];
  for (const [name, run] of Object.entries(exports)) {
    if (!name.startsWith("test_") || typeof run !== "function") continue;
    const data = { writerRuntime: process.version, file, name };
    const invocation = trace.begin();
    trace.record("test-invocation", invocation, { pid: process.pid, data });
    const recordResult = (outcome: string): void =>
      trace.record("test-result", invocation, {
        pid: process.pid,
        data: { ...data, outcome, assertionCoverageCertified: false },
      });
    const refusals = enterCase(name, helper);
    const started = Date.now();
    try {
      const skipped = (await run()) === false;
      const refused = refusals();
      if (refused.length)
        throw new Error(`The case started ${refused.join(", ")}`);
      recordResult(skipped ? "skipped" : "returned");
      results.push({
        name,
        status: skipped ? "skipped" : "returned",
        milliseconds: Date.now() - started,
      });
    } catch (error) {
      recordResult("threw");
      results.push({
        ...fail(name, `Test failed: ${name} (${file})`, error),
        milliseconds: Date.now() - started,
      });
    }
  }
  return results;
}

/** Print a failure with every nested cause, and return its result. */
function fail(
  name: string,
  message: string,
  cause?: unknown,
): UnitWorkerPool.IResult {
  console.dir(new Error(message, { cause }), { depth: null });
  return { name, status: "failed", milliseconds: 0 };
}

/**
 * Give the next case the environment and folder this one started with.
 *
 * Which cases share a worker depends on timing, so a change one of them leaves
 * behind would fail another only sometimes.
 */
function restoreState(environment: NodeJS.ProcessEnv, directory: string): void {
  for (const name of Object.keys(process.env))
    if (!(name in environment)) delete process.env[name];
  for (const [name, value] of Object.entries(environment))
    if (process.env[name] !== value) process.env[name] = value;
  process.chdir(directory);
}

/** Block until the parent names a file; `undefined` once it closed the pipe. */
function receive(): UnitWorkerPool.ICommand | undefined {
  const chunk = Buffer.alloc(4096);
  while (!received.includes(LINE_FEED)) {
    let length: number;
    try {
      length = readSync(CHANNEL, chunk, 0, chunk.length, null);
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
  return JSON.parse(line) as UnitWorkerPool.ICommand;
}

function send(report: UnitWorkerPool.Report): void {
  let bytes = Buffer.from(JSON.stringify(report) + "\n");
  while (bytes.length) bytes = bytes.subarray(writeSync(CHANNEL, bytes));
}

interface ITrace {
  begin(): string | undefined;
  record(
    event: string,
    invocation: string | undefined,
    fields: Record<string, unknown>,
  ): void;
}
