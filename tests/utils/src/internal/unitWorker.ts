/**
 * Worker process of `UnitWorkerPool`. It only connects `serveUnitCases` to this
 * process: descriptor 3 is the pipe, which stays open until the process ends.
 */
import fs from "node:fs";
import { createRequire } from "node:module";

import { E2eProcessTrace } from "../E2eProcessTrace";
import type { createUnitRefusals } from "./createUnitRefusals";
import { serveUnitCases } from "./serveUnitCases";

// Cases may replace functions of the builtin modules. The protocol keeps its own.
const { readSync } = fs;
const CHANNEL = 3;
const OPEN_NOTICE_MS = 10_000;

const require = createRequire(import.meta.url);
const traceRuntime = require(E2eProcessTrace.runtimePath);
// The pool preloaded this very module.
const { enterCase, forgetTimers, startTimer, write } =
  require("./installUnitProcessGuard.cjs") as {
    enterCase: ReturnType<typeof createUnitRefusals>["enter"];
    forgetTimers: () => void;
    startTimer: typeof setTimeout;
    write: (bytes: Buffer) => number;
  };
await serveUnitCases({
  read: (buffer) => readSync(CHANNEL, buffer, 0, buffer.length, null),
  write,
  print: (text) => console.log(text),
  now: Date.now,
  enterCase,
  state: process,
  pid: process.pid,
  trace: process.env.TTSC_UNIT_TRACE ? traceRuntime.unitReceipts : traceRuntime,
});

// The worker ends once nothing is open. A handle a case leaked keeps it alive
// until the pool ends it, and only the worker can name that handle.
forgetTimers();
startTimer(
  () =>
    console.error("Still open:", process.getActiveResourcesInfo().join(", ")),
  OPEN_NOTICE_MS,
).unref();
