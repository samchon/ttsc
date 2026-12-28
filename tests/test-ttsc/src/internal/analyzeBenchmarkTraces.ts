import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../utils/src/TestProject";
import { runBenchmarkCommand } from "./runBenchmarkCommand";

/** The numbers of one arm that the trace cases compare. */
export interface IBenchmarkArmAnalysis {
  runs: number;
  medianTokens: number;
  medianTools: number;
  medianByLane: Record<string, number>;
}

/**
 * Analyzes authored traces with the benchmark's own command.
 *
 * @param traces Events of each trace, by its arm and run as `graph-run-1`.
 * @param samples Samples of the report, by arm.
 */
export async function analyzeBenchmarkTraces(
  traces: Record<string, object[]>,
  samples: Record<string, object[]> = {},
): Promise<Record<string, IBenchmarkArmAnalysis>> {
  const root = TestProject.tmpdir("traces-");
  for (const [name, events] of Object.entries(traces))
    fs.writeFileSync(
      path.join(root, `${name}.stream.jsonl`),
      events.map((event) => JSON.stringify(event)).join("\n"),
    );
  const report = path.join(root, "cell.raw.json");
  const out = path.join(root, "analysis.json");
  fs.writeFileSync(report, JSON.stringify({ traceDir: root, samples }));
  const result = await runBenchmarkCommand(
    new URL(
      "../../../../benchmarks/graph/src/TtscBenchmarkGraphTraceAnalyzer.ts",
      import.meta.url,
    ),
    "TtscBenchmarkGraphTraceAnalyzer",
    [`--report=${report}`, `--out=${out}`],
  );
  assert.deepEqual(result, {}, "the analyzer did not finish");
  return JSON.parse(fs.readFileSync(out, "utf8")).arms;
}
