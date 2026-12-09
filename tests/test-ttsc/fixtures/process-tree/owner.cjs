// A launcher-like owner: it starts a background worker the way ttsx starts a
// dependency prebuild worker, records the worker's pid, and then blocks until
// the test kills it, so its own cleanup never runs.
const fs = require("node:fs");
const { ProcessTree } = require(process.env.PROCESS_TREE_MODULE);
const worker = ProcessTree.spawn(
  process.execPath,
  [...process.execArgv, process.env.WORKER_SCRIPT, String(process.pid)],
  { stdio: "ignore", windowsHide: true },
);
worker.on("error", () => undefined);
fs.writeFileSync(process.env.WORKER_PID_FILE, String(worker.pid));
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
