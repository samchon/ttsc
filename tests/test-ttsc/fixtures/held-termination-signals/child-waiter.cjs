// A launcher-like run: it holds SIGTERM for cleanup, as ttsx does, waits once
// as an admission does, announces itself, and then waits for a child process in
// the same synchronous stretch, as a compile follows the admission.
const fs = require("node:fs");
const { HeldTerminationSignals } = require(process.env.SIGNALS_MODULE);
const { spawnSyncResilient } = require(process.env.SPAWN_MODULE);
HeldTerminationSignals.hold("SIGTERM", () => {
  fs.writeFileSync(process.env.CLEANED_FILE, "");
  process.exit(0);
});
HeldTerminationSignals.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);
fs.writeFileSync(process.env.READY_FILE, "");
spawnSyncResilient(
  process.execPath,
  ["-e", "setTimeout(() => undefined, 5000)"],
  { stdio: "ignore" },
);
process.stdout.write("child ended");
