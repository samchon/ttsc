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
      ![
        "PATH",
        "GOROOT",
        "TTSC_NODE_BINARY",
        "TTSC_GO_COVERAGE",
        "GOCOVERDIR",
      ].includes(name.toUpperCase()),
  ),
);
// Go gives a covered test a folder outside its own, so the counts are written
// here and join those of the other binaries once the tests are done.
const shared = process.env.TTSC_GO_COVERAGE;
const counts = path.join(folder, "go-coverage");
const words = process.argv.slice(3);
const assigned = shared
  ? words.findIndex((word) => word.startsWith("-test.gocoverdir="))
  : -1;
if (assigned !== -1) {
  const given = words[assigned].slice(words[assigned].indexOf("=") + 1);
  fs.cpSync(given, counts, { recursive: true });
  words[assigned] = `-test.gocoverdir=${counts}`;
}
const child = spawn(process.argv[2], words, {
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
// Forward termination signals so the child binary exits and its temp folder is
// cleaned up; Go also uses SIGQUIT on POSIX to dump goroutines on timeout.
const signals =
  process.platform === "win32"
    ? ["SIGINT", "SIGTERM"]
    : ["SIGINT", "SIGTERM", "SIGQUIT"];
const listeners = signals.map((signal) => {
  const listener = () => {
    if (child.exitCode === null && child.signalCode === null)
      child.kill(signal);
  };
  process.on(signal, listener);
  return [signal, listener];
});
const detachSignals = () => {
  for (const [signal, listener] of listeners) process.off(signal, listener);
};
child.once("error", (error) => {
  detachSignals();
  console.error(error);
  process.exitCode = 1;
});
child.once("close", (code) => {
  detachSignals();
  if (assigned !== -1) shareCounts();
  fs.rmSync(folder, { force: true, maxRetries: 10, recursive: true });
  process.exitCode = code ?? 1;
});

// Go lists the blocks of every covered package in a file of its own beside the
// counts, so a package that no test links is known too.
function shareCounts() {
  const places = fs.readdirSync(counts).map((name) => path.join(counts, name));
  const list = path.join(counts, "metafiles.txt");
  if (fs.existsSync(list))
    places.push(...JSON.parse(fs.readFileSync(list, "utf8")).MetaFileFragments);
  for (const place of places) {
    const name = path.basename(place);
    // A name holds the digest of what the file describes, or a process and time.
    if (/^cov(?:meta|counters)\./.test(name))
      fs.copyFileSync(place, path.join(shared, name));
  }
}
