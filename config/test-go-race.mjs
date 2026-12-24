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

// Each Go command links its packages' test binaries again. The packages tested
// whole share one command, and so do the patterns of one package.
const commands = new Map();
for (const entry of process.argv.length > 2 ? process.argv.slice(2) : LANE) {
  const [population, pattern] = entry.split("=");
  const key = pattern ? population : "";
  if (!commands.has(key)) commands.set(key, []);
  commands.get(key).push({ entry, population, pattern, passed: 0 });
}

const failures = [];
for (const entries of commands.values()) {
  const patterns = entries.flatMap(({ pattern }) => pattern ?? []);
  const result = spawnSync(
    "go",
    [
      "test",
      "-race",
      // `pnpm run test:go` vets the same files; none is specific to this build.
      "-vet=off",
      "-count=1",
      "-json",
      ...(patterns.length ? ["-run", patterns.join("|")] : []),
      ...new Set(entries.map(({ population }) => population)),
    ],
    {
      cwd: fileURLToPath(new URL("../", import.meta.url)),
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  if (result.error) throw result.error;

  // A pass has nothing to say, and a failure needs everything.
  const output = [];
  for (const line of result.stdout.split("\n")) {
    if (!line.startsWith("{")) {
      if (line) output.push(`${line}\n`);
      continue;
    }
    const { Action, Output, Package, Test } = JSON.parse(line);
    if (Output) output.push(Output);
    if (Action !== "pass" || !Test || Test.includes("/")) continue;
    for (const item of entries)
      if (
        Package.endsWith(item.population.replace(/^\.|\/$/g, "")) &&
        (!item.pattern || new RegExp(item.pattern).test(Test))
      )
        ++item.passed;
  }
  for (const { entry, passed } of entries)
    if (result.status === 0 && passed) console.log(`${entry}: ${passed} passed`);
    else failures.push(`${entry}: ${passed ? "failed" : "no test passed"}`);
  if (result.status !== 0 || entries.some(({ passed }) => !passed))
    process.stdout.write(output.join(""));
}
for (const failure of failures) console.error(failure);
process.exitCode = failures.length ? 1 : 0;
