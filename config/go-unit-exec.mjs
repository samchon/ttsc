import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Runs a Go unit test binary for `go test -exec` where no program is found by
// name. A unit test proves a decision in process: one that starts Go, Node or a
// built host belongs to the E2E suite and fails here. `go test` itself puts
// GOROOT/bin back on PATH, so only its -exec program can take it away.
//
// The binary gets a temporary folder of its own, the only place that
// config/go-unit-guard.mjs lets it write in. Tests compare paths with what the
// system answers, so the folder has its physical name.
const folder = fs.realpathSync.native(
  fs.mkdtempSync(path.join(os.tmpdir(), "go-")),
);
const environment = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) =>
      !["PATH", "GOROOT", "TTSC_NODE_BINARY"].includes(name.toUpperCase()),
  ),
);
const child = spawn(process.argv[2], process.argv.slice(3), {
  env: {
    ...environment,
    PATH: "",
    TEMP: folder,
    TMP: folder,
    TMPDIR: folder,
    TTSC_GO_UNIT_FOLDER: folder,
  },
  stdio: "inherit",
});
// Go asks a test that exceeds its limit for its goroutines with this signal.
if (process.platform !== "win32")
  process.on("SIGQUIT", () => child.kill("SIGQUIT"));
child.once("error", (error) => {
  console.error(error);
  process.exitCode = 1;
});
child.once("close", (code) => {
  fs.rmSync(folder, { force: true, maxRetries: 10, recursive: true });
  process.exitCode = code ?? 1;
});
