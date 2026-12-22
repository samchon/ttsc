import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Runs the Go tests whose code shares state between goroutines under the race
// detector. Arguments replace the list:
//   node config/test-go-race.mjs <package>[=<test pattern>]...
//
// `go test -run` succeeds when nothing matches, so a renamed test would leave
// the lane without a word. Every entry must report a pass of its own.
const LANE = [
  // Programs that emit at the same time share the driver.
  "./packages/ttsc/test/driver=^TestEmitWithPluginTransformerDistinctProgramsConcurrently$",
  // The proxy's two pumps and its plugin requests share the session.
  "./packages/ttsc/test/driver=^TestLSP",
  "./packages/ttsc/internal/lspserver",
  "./packages/ttsc/driver/residentmemory",
  // A session prints declaration signatures in parallel.
  "./packages/ttsc/driver=^TestSessionDiagnosticsFollowDeclarationChanges$",
];

const failures = [];
for (const entry of process.argv.length > 2 ? process.argv.slice(2) : LANE) {
  const [population, pattern] = entry.split("=");
  const result = spawnSync(
    "go",
    [
      "test",
      "-race",
      "-count=1",
      "-json",
      ...(pattern ? ["-run", pattern] : []),
      population,
    ],
    {
      cwd: fileURLToPath(new URL("../", import.meta.url)),
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  if (result.error) throw result.error;

  let passed = 0;
  // A pass has nothing to say, and a failure needs everything.
  const output = [];
  for (const line of result.stdout.split("\n")) {
    if (!line.startsWith("{")) {
      if (line) output.push(`${line}\n`);
      continue;
    }
    const { Action, Output, Test } = JSON.parse(line);
    if (Output) output.push(Output);
    if (Action === "pass" && Test && !Test.includes("/")) ++passed;
  }
  if (result.status === 0 && passed) {
    console.log(`${entry}: ${passed} passed`);
    continue;
  }
  process.stdout.write(output.join(""));
  failures.push(`${entry}: ${passed ? "failed" : "no test passed"}`);
}
for (const failure of failures) console.error(failure);
process.exitCode = failures.length ? 1 : 0;
