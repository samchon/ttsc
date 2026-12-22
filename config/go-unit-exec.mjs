import { spawn } from "node:child_process";

// Runs a Go unit test binary for `go test -exec` where no program is found by
// name. A unit test proves a decision in process: one that starts Go, Node or a
// built host belongs to the E2E suite and fails here. `go test` itself puts
// GOROOT/bin back on PATH, so only its -exec program can take it away.
const environment = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) =>
      !["PATH", "GOROOT", "TTSC_NODE_BINARY"].includes(name.toUpperCase()),
  ),
);
const child = spawn(process.argv[2], process.argv.slice(3), {
  env: { ...environment, PATH: "" },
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
  process.exitCode = code ?? 1;
});
