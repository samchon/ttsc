import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Runs the named Go tests of one package under the race detector:
//   node config/test-go-race.mjs <package> <test>...
//
// `go test -run` succeeds when nothing matches, so a renamed test would leave
// the lane without a word. Every name must report its own pass.
const [population, ...names] = process.argv.slice(2);
if (!population || !names.length)
  throw new Error("Usage: test-go-race.mjs <package> <test>...");
const result = spawnSync(
  "go",
  [
    "test",
    "-race",
    "-count=1",
    "-json",
    "-run",
    `^(${names.join("|")})$`,
    population,
  ],
  {
    cwd: fileURLToPath(new URL("../", import.meta.url)),
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "inherit"],
  },
);
if (result.error) throw result.error;

const passed = new Set();
for (const line of result.stdout.split("\n")) {
  if (!line.startsWith("{")) {
    if (line) console.log(line);
    continue;
  }
  const { Action, Output, Test } = JSON.parse(line);
  if (Output) process.stdout.write(Output);
  if (Action === "pass") passed.add(Test);
}
const missing = names.filter((name) => !passed.has(name));
if (missing.length) console.error(`Did not pass: ${missing.join(", ")}`);
process.exitCode = result.status || (missing.length ? 1 : 0);
