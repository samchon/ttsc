import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

import platformPackage from "../packages/ttsc/build/platform-package.cjs";

// Keep independent Go populations observable when native tests fail. Go owns
// package discovery, per-package timeouts and the final test verdicts.
const root = fileURLToPath(new URL("../", import.meta.url));
const firstParty = [
  ...["banner", "evidence", "lint", "paths", "strip", "ttsc", "wasm"].map(
    (name) => `./packages/${name}/...`,
  ),
  "./website/compiler/...",
];
// A unit test finds no program by name, so none runs Go, Node or a built host.
// Go splits -exec itself, without a shell. Forward slashes and quoted words
// preserve Windows drive paths and spaces there.
const inProcess = [
  process.execPath,
  fileURLToPath(new URL("./go-unit-exec.mjs", import.meta.url)),
]
  .map((word) => JSON.stringify(word.replaceAll(path.sep, "/")))
  .join(" ");
const populations = [refuseOwnPrograms()];
populations.push(await run([
  "test",
  "-count=1",
  "-exec",
  inProcess,
  ...firstParty,
  // Recursive Go patterns stop at nested module boundaries, including shims.
  ...["shim/ast", "shim/compiler", "shim/vfs", "tools/gen_facade", "tools/gen_shims", "tools/shim_audit"].map(
    (name) => `./packages/ttsc/${name}/...`,
  ),
]));
// This maintained fixture has its own dependency-free module outside go.work.
// Run its direct units independently without changing consumer workspace inputs.
populations.push(await run([
  "-C", "packages/ttsc/test/go-transformer", "test", "-count=1", "-exec", inProcess, "./...",
], { ...process.env, GOWORK: "off" }));
// The process-lifetime observer is another standalone fixture module. Its
// original-handle units must run even when another Go population fails.
populations.push(await run([
  "-C", "packages/ttsc/test/fixtures/process-observer", "test", "-count=1", "-exec", inProcess, "./...",
], { ...process.env, GOWORK: "off" }));
// The shared native cache-probe fixture owns its portable gate receipt tests.
// Keep this standalone module independent of product and observer failures.
populations.push(await run([
  "-C", "packages/unplugin/test/fixtures/native-transform-producer", "test", "-count=1", "-exec", inProcess, ".",
], { ...process.env, GOWORK: "off" }));
// The 7.1 bridges are standalone modules: Go admits their imports of the
// compiler's internal tree only inside their own module graph.
for (const bridge of ["ast", "compiler", "vfs"])
  populations.push(await run([
    "-C", `packages/ttsc/bridge/${bridge}`, "test", "-count=1", "-exec", inProcess, "./...",
  ], { ...process.env, GOWORK: "off" }));
process.exitCode = populations.find((status) => status !== 0) ?? 0;

// A test can still start a program by its path: its own binary, or the Go SDK it
// was built with. No test source may name either, or bypass the package os/exec.
function refuseOwnPrograms() {
  const { status, stdout, stderr } = spawnSync(
    "git",
    [
      "grep", "-nE",
      String.raw`os\.(StartProcess|Executable)\(|os\.Args\[0\]|runtime\.GOROOT\(|(syscall|unix|windows)\.(ForkExec|Exec|StartProcess|CreateProcess)\(`,
      "--", "packages/*_test.go", "packages/*/test/internal/*.go", "website/compiler/*_test.go",
    ],
    { cwd: root, encoding: "utf8" },
  );
  if (status === 1) return 0;
  console.error(
    status === 0
      ? `A unit test must not start a process:\n${stdout}`
      : `The search for programs in Go tests failed: ${stderr}`,
  );
  return 1;
}

// Await each complete Go population and retain launch failures and native
// child exit codes. No command shell interprets Go arguments or environment.
//
// Go's cache separates packages by these compile settings. Tests that differ
// from the shipped build would compile the whole TypeScript compiler again.
//
// TTSC_CI_GO_JSON names a file that receives Go's -json event stream for the
// CI receipt gate. The console still reads like plain `go test`: package
// lines print as they arrive, and a test's own output prints only when it
// fails.
async function run(args, env = process.env) {
  const { COMPILE } = platformPackage;
  const json = process.env.TTSC_CI_GO_JSON;
  if (json && !path.isAbsolute(json))
    throw new Error(`TTSC_CI_GO_JSON must be an absolute file path: ${json}`);
  args.splice(
    args.indexOf("test") + 1,
    0,
    ...COMPILE.flags,
    ...(json ? ["-json"] : []),
  );
  const child = spawn("go", args, {
    cwd: root,
    env: { ...env, ...COMPILE.env },
    stdio: ["inherit", json ? "pipe" : "inherit", "inherit"],
  });
  const exited = new Promise((resolve) => {
    child.once("error", (error) => {
      console.error(error);
      resolve(1);
    });
    child.once("close", (code, signal) => {
      if (signal) console.error(`Go test terminated by ${signal}`);
      resolve(code ?? 1);
    });
  });
  if (json) {
    const sink = fs.openSync(json, "a");
    const pending = new Map();
    try {
      for await (const line of readline.createInterface({
        input: child.stdout,
        crlfDelay: Infinity,
      })) {
        fs.writeSync(sink, line + "\n");
        renderGoEvent(line, pending);
      }
      for (const output of pending.values()) process.stdout.write(output);
    } finally {
      fs.closeSync(sink);
    }
  }
  return exited;
}

function renderGoEvent(line, pending) {
  let row;
  try {
    row = JSON.parse(line);
  } catch {
    process.stdout.write(line + "\n");
    return;
  }
  if (row.Test === undefined) {
    // A test binary that dies mid-test (a panic or timeout) reports no
    // terminal event for its running tests, only the package's own lines.
    // Plain `go test` shows their output first, so print it before them.
    for (const [key, output] of pending)
      if (key.startsWith(`${row.Package}\0`)) {
        process.stdout.write(output);
        pending.delete(key);
      }
    if (typeof row.Output === "string") process.stdout.write(row.Output);
    return;
  }
  const key = `${row.Package}\0${row.Test}`;
  if (row.Action === "output") {
    pending.set(key, (pending.get(key) ?? "") + row.Output);
    return;
  }
  if (row.Action === "fail") process.stdout.write(pending.get(key) ?? "");
  if (row.Action === "pass" || row.Action === "fail" || row.Action === "skip")
    pending.delete(key);
}
