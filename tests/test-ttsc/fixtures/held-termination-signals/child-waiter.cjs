// A launcher-like run: it holds SIGTERM for cleanup, as ttsx does, waits once
// as an admission does, and then waits for a child process in the same
// synchronous stretch, as a compile follows the admission. The child announces
// itself and runs until the test ends it, or for a minute without a test.
const fs = require("node:fs");
const { HeldTerminationSignals } = require(process.env.SIGNALS_MODULE);
const { spawnSyncResilient } = require(process.env.SPAWN_MODULE);
HeldTerminationSignals.hold("SIGTERM", () => {
  fs.writeFileSync(process.env.CLEANED_FILE, "");
  process.exit(0);
});
HeldTerminationSignals.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);
spawnSyncResilient(
  process.execPath,
  [
    "-e",
    [
      'const fs = require("node:fs");',
      'fs.writeFileSync(process.env.READY_FILE, "");',
      "const end = () => fs.existsSync(process.env.END_FILE) && process.exit();",
      "setInterval(end, 10);",
      "setTimeout(() => process.exit(), 60000);",
    ].join("\n"),
  ],
  { stdio: "ignore" },
);
process.stdout.write("child ended");
