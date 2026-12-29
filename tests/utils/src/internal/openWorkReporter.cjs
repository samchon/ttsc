"use strict";
const fs = require("node:fs");
const { parentPort } = require("node:worker_threads");

const { Log } = require("./OpenWorkRuntime.cjs");

const log = new Log();
parentPort.on("message", (message) => log.accept(message, performance.now()));
setInterval(() => {
  for (const line of log.lines(performance.now())) {
    // The streams of a worker pass through the thread that may be blocked.
    try { fs.writeSync(2, `${line}\n`); } catch {}
  }
}, 10_000);
