// A launcher-like run: it holds the termination signals for cleanup, as ttsx
// does, announces itself, and then waits for the runtime directory lock the
// test holds over RUNTIME_ROOT.
const fs = require("node:fs");
const { HeldTerminationSignals } = require(process.env.SIGNALS_MODULE);
const { withRuntimeDirectoryLock } = require(process.env.LOCK_MODULE);
for (const signal of ["SIGINT", "SIGTERM"])
  HeldTerminationSignals.hold(signal, () => undefined);
fs.writeFileSync(process.env.READY_FILE, "");
withRuntimeDirectoryLock(process.env.RUNTIME_ROOT, () => undefined);
process.stdout.write("acquired");
