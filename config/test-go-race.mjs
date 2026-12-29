import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { judgeUnitSkip } from "../tests/utils/src/internal/judgeUnitSkip.ts";
import { unitPopulation } from "../tests/utils/src/internal/unitPopulation.ts";
import { judgeRaceTests } from "./judgeRaceTests.ts";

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
  // The rule engine walks the files of a Program in parallel. Its other tests
  // run on one goroutine and would take minutes under the detector.
  "./packages/lint/linthost=^TestLintPackagesRunFilesBesideBlockedOnes$",
  "./packages/lint/linthost=^TestLintWorkersJoinBeforeRecovery$",
  "./packages/lint/linthost=^TestImportTargetsShareOverlappingQuestions$",
  "./packages/lint/linthost=^TestConfigProofsEvaluateASharedConfigOnce$",
  "./packages/lint/linthost=^TestOptionsCacheReusesAndBoundsEntries$",
  "./packages/lint/linthost=^TestUserPatternCacheParallelReusesResults$",
  "./packages/lint/linthost=^TestRunWithIOIsolatesConcurrentCommandStreams$",
  // The disk witness of the graph and the printer of a transform have workers.
  "./packages/ttsc/cmd/ttscgraph",
  "./packages/ttsc/utility",
  "./packages/ttsc/test/utility",
  // Each reads or ends another process, or a request, beside its own work.
  "./packages/ttsc/internal/compileserve",
  "./packages/ttsc/internal/sourceprocess",
  "./packages/ttsc/internal/watchhelper",
  "./packages/lint/internal/heapprofile",
  "./packages/wasm/test/host",
];

// Each Go command links its packages' test binaries again. The packages tested
// whole share one command, and so do the patterns of one package.
const commands = new Map();
for (const entry of process.argv.length > 2 ? process.argv.slice(2) : LANE) {
  const [population, pattern] = entry.split("=");
  const key = pattern ? population : "";
  if (!commands.has(key)) commands.set(key, []);
  commands.get(key).push({ entry, population, pattern });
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

  const verdict = judgeRaceTests(
    entries,
    result.status,
    result.stdout,
    (name, skipped) =>
      judgeUnitSkip(unitPopulation.skips, name, skipped, process.platform),
  );
  for (const { entry, tests } of verdict.passed)
    console.log(`${entry}: ${tests} passed`);
  // A pass has nothing to say, and a failure needs everything.
  if (verdict.failures.length) process.stdout.write(verdict.output);
  failures.push(...verdict.failures);
}
for (const failure of failures) console.error(failure);
process.exitCode = failures.length ? 1 : 0;
