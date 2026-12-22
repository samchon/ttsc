/**
 * Worker process of `UnitWorkerPool`. It only connects `serveUnitCases` to this
 * process: descriptor 3 is the pipe, and the parent's end closes it.
 */
import fs from "node:fs";
import { createRequire } from "node:module";

import { E2eProcessTrace } from "../E2eProcessTrace";
import type { createUnitRefusals } from "./createUnitRefusals";
import { serveUnitCases } from "./serveUnitCases";

// Cases may replace functions of the builtin modules. The protocol keeps its own.
const { readSync, writeSync } = fs;
const CHANNEL = 3;
const LINGER_MS = 30_000;
const GRACE_MS = 1_000;
const { setTimeout } = globalThis;

const require = createRequire(import.meta.url);
const traceRuntime = require(E2eProcessTrace.runtimePath);
// The pool preloaded this very module.
const { enterCase } = require("./installUnitProcessGuard.cjs") as {
  enterCase: ReturnType<typeof createUnitRefusals>["enter"];
};
const finished = await serveUnitCases({
  read: (buffer) => readSync(CHANNEL, buffer, 0, buffer.length, null),
  write: (bytes) => writeSync(CHANNEL, bytes),
  print: (text) => console.log(text),
  now: Date.now,
  enterCase,
  grace: () => new Promise((resolve) => setTimeout(resolve, GRACE_MS)),
  state: process,
  pid: process.pid,
  trace: process.env.TTSC_UNIT_TRACE
    ? traceRuntime.unitReceipts
    : traceRuntime,
});
// The pool starts another worker for the files that are left.
if (!finished) process.exit(1);

// The worker ends once nothing is open. A handle a case leaked would keep it,
// and with it the whole run, alive without a word.
setTimeout(() => {
  console.error("Still open:", process.getActiveResourcesInfo().join(", "));
  process.exit(1);
}, LINGER_MS).unref();
