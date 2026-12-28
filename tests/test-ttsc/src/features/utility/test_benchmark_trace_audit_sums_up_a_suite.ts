import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";
import { auditBenchmarkTrace } from "../../internal/auditBenchmarkTrace";

/**
 * Verifies every number that the audit reports for a suite and for the
 * comparison of two audits.
 *
 * Each number is named at several places of the auditor, so one of them can be
 * lost or taken from a neighbor without an error.
 *
 * 1. Audit a folder with two cells. One used the graph and the shell and has a
 *    baseline, the other answered without a tool.
 * 2. Compare all numbers of the suite with their sums, by hand.
 * 3. Compare the calls that stand out, and the cells whose graph arm is invalid.
 * 4. Compare the audit with a copy whose numbers moved, and require exactly these
 *    differences.
 *
 * @evidence contracts/testing.md#behavioral-verification The case runs the audit command over authored traces and reads the files that it writes.
 * @evidence contracts/testing.md#independent-expectations The texts have lengths of whole tokens, four characters each, so every sum follows from the lines above the table. A median of two cells is their mean.
 * @evidence contracts/testing.md#distinguishing-cases The two cells differ in every number that their traces can move, and so do input, output, exact, candidate and replayed tokens of the first one. The whole list of numbers is compared, so a lost or an added one fails as well.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary folder and starts no process.
 */
export async function test_benchmark_trace_audit_sums_up_a_suite(): Promise<void> {
  const root = TestProject.tmpdir("audit-suite-");
  const write = (repo: string, events: object[]): void => {
    const traceDir = path.join(root, repo);
    fs.mkdirSync(traceDir);
    fs.writeFileSync(
      path.join(traceDir, "graph-run-1.stream.jsonl"),
      events.map((event) => JSON.stringify(event)).join("\n"),
    );
    fs.writeFileSync(
      path.join(root, `${repo}.raw.json`),
      JSON.stringify({ ...CELL, repo, traceDir }),
    );
  };

  // 1.
  // Input of the tools: 4, 12, 12 and 13 tokens. Output: 100, 300, 300 and 200.
  // The second trace repeats the first one, and the third names no target.
  write("alpha", [
    item({ type: "reasoning", text: "visible reasoning text" }),
    item({ type: "agent_message", text: "final answer" }),
    item({
      type: "command_execution",
      command: "rg -n helper src",
      aggregated_output: "c".repeat(400),
    }),
    trace({ from: "a", to: "b" }, "m".repeat(1_200)),
    trace({ from: "a", to: "b" }, "m".repeat(1_200)),
    trace({ from: "a", maxDepth: 6 }, "o".repeat(800)),
    turn(6_000, 1_000, 500, 70),
    turn(800, 200, 100, 30),
  ]);
  write("beta", [
    item({ type: "agent_message", text: "ok" }),
    turn(1_000, 0, 100, 20),
  ]);
  const baseline = path.join(root, "baseline.json");
  fs.writeFileSync(
    baseline,
    JSON.stringify({
      agent: {
        cells: [
          {
            ...CELL,
            repo: "alpha",
            tool: "baseline",
            samples: { baseline: [{ tokens: 12_800 }] },
          },
        ],
      },
    }),
  );
  const audit = await run(root, `--dir=${root}`, `--baseline=${baseline}`);
  const { suite } = audit;

  // 2.
  assert.deepEqual(numbersOf(suite), {
    cells: 2,
    runs: 2,
    failedRuns: 0,
    graphArmRuns: 2,
    graphArmRunsWithoutMcp: 1,
    graphArmRunsWithShell: 1,
    medianTokens: 4_250, // 7,400 and 1,100
    medianCachedInputTokens: 600,
    medianReasoningTokens: 60,
    medianUncachedInputTokens: 3_300, // 5,600 and 1,000
    medianVisibleTraceMaterialTokens: 472.5, // 3 + 41 + 900 and 1
    medianInputTokensNotExplainedByVisibleTraceMaterial: 3_427.5,
    medianUncachedInputTokensNotExplainedByVisibleTraceMaterial: 2_827.5,
    medianToolCalls: 2,
    medianCommandCalls: 0.5,
    medianMcpCalls: 1.5,
    medianAssistantMessages: 1,
    medianAssistantMessageEstimatedTokens: 2,
    reasoningTextRuns: 1,
    totalReasoningTextItems: 1,
    medianEstimatedToolOutputTokens: 450,
    medianEstimatedMcpContentTextTokens: 400,
    medianEstimatedDetailsSourceTokens: 0,
    medianEstimatedDetailsDependencyTokens: 0,
    medianEstimatedDetailsCoveredEvidenceTextTokens: 0,
    medianEstimatedTraceEvidenceTokens: 0,
    medianEstimatedGraphReplaceableTokens: 50,
    medianReplacementSurfaceOutputTokens: 200, // 100 of the shell, 300 repeated
    medianExactAvoidableOutputTokens: 150,
    medianDuplicateMcpOutputTokens: 150,
    medianCandidateOverfetchTokens: 100,
    medianExactAvoidablePromptReplayTokens: 150,
    medianReplacementSurfacePromptReplayTokens: 200,
    medianCandidateOverfetchPromptReplayTokens: 100,
    totalEstimatedGraphReplaceableTokens: 100,
    totalExactAvoidableOutputTokens: 300,
    totalCandidateOverfetchTokens: 200,
    totalExactAvoidablePromptReplayTokens: 300,
    totalReplacementSurfacePromptReplayTokens: 400,
    totalCandidateOverfetchPromptReplayTokens: 200,
    comparableBaselineCells: 1,
    totalMedianTokensSavedVsBaseline: 5_400,
    medianTokensSavedPctVsBaseline: 42.1875,
    totalExactAdditionalOutputTokensVsBaseline: 300,
    totalStrictExactTokensSavedVsBaseline: 5_700,
    medianStrictExactTokensSavedPctVsBaseline: 44.53125,
    totalReplacementSurfaceOutputTokensVsBaseline: 400,
    totalCandidateAdditionalOutputTokensVsBaseline: 200,
    totalExactAdditionalPromptReplayTokensVsBaseline: 300,
    totalReplacementSurfacePromptReplayTokensVsBaseline: 400,
    totalCandidateAdditionalPromptReplayTokensVsBaseline: 200,
    totalLowerBoundTokensSavedVsBaseline: 5_800,
    medianLowerBoundTokensSavedPctVsBaseline: 45.3125,
    totalCandidateCeilingTokensSavedVsBaseline: 6_000,
    medianCandidateCeilingTokensSavedPctVsBaseline: 46.875,
    totalLowerBoundTokensWithObservedPromptReplaySavedVsBaseline: 6_200,
    totalCandidateCeilingTokensWithObservedPromptReplaySavedVsBaseline: 6_600,
  });

  // 3.
  assert.equal(audit.reasoningTextAvailable, true);
  assert.ok(audit.cells.every(({ report }) => path.isAbsolute(report)));
  assert.deepEqual(suite.topCommandHotspots.map(standOut), [
    { count: 1, output: 100, exact: 0, replacement: 100, candidate: 0 },
  ]);
  assert.deepEqual(suite.topMcpHotspots.map(standOut), [
    { count: 2, output: 600, exact: 300, replacement: 300, candidate: 0 },
    { count: 1, output: 200, exact: 0, replacement: 0, candidate: 200 },
  ]);
  const repos = (cells: { repo: string }[]) => cells.map(({ repo }) => repo);
  assert.deepEqual(repos(suite.graphRunsWithoutMcpCells), ["beta"]);
  assert.deepEqual(repos(suite.graphRunsWithShellCells), ["alpha"]);

  // 4.
  const before = path.join(root, "before.json");
  const after = path.join(root, "after.json");
  fs.writeFileSync(before, JSON.stringify(audit));
  const moved = {
    medianTokens: -12,
    totalLowerBoundTokensSavedVsBaseline: 12,
    totalCandidateCeilingTokensSavedVsBaseline: 13,
  };
  fs.writeFileSync(
    after,
    JSON.stringify({
      ...audit,
      suite: {
        ...suite,
        medianTokens: 4_238,
        totalLowerBoundTokensSavedVsBaseline: 5_812,
        totalCandidateCeilingTokensSavedVsBaseline: 6_013,
      },
    }),
  );
  const comparison = await run(root, `--compare=${before},${after}`);
  const still = {
    medianTokens: 0,
    medianReasoningTokens: 0,
    medianToolCalls: 0,
    medianCommandCalls: 0,
    medianMcpCalls: 0,
    graphArmRunsWithoutMcp: 0,
    medianAssistantMessages: 0,
    medianEstimatedToolOutputTokens: 0,
    medianExactAvoidableOutputTokens: 0,
    medianReplacementSurfaceOutputTokens: 0,
    medianCandidateOverfetchTokens: 0,
    totalMedianTokensSavedVsBaseline: 0,
    totalStrictExactTokensSavedVsBaseline: 0,
    totalLowerBoundTokensSavedVsBaseline: 0,
    totalCandidateCeilingTokensSavedVsBaseline: 0,
  };
  assert.deepEqual(
    comparison.deltas.map(({ deltaFromFirst }) => deltaFromFirst),
    [still, { ...still, ...moved }],
  );
}

/** What both raw reports and the baseline of a cell say about it. */
const CELL = {
  tool: "ttsc-graph",
  model: "codex-gpt",
  effort: "high",
  promptId: "prompt",
  promptFamily: "common",
};

interface IHotspot {
  count: number;
  estimatedOutputTokens: number;
  estimatedExactAvoidableOutputTokens: number;
  estimatedReplacementSurfaceOutputTokens: number;
  estimatedCandidateOverfetchTokens: number;
}

/** What the command writes: an audit, or the comparison of two. */
interface IOutput {
  cells: { report: string }[];
  deltas: { deltaFromFirst: Record<string, number> }[];
  reasoningTextAvailable: boolean;
  suite: Record<string, unknown> & {
    graphRunsWithShellCells: { repo: string }[];
    graphRunsWithoutMcpCells: { repo: string }[];
    topCommandHotspots: IHotspot[];
    topMcpHotspots: IHotspot[];
  };
}

/** Run the command to its return, and read the file that it wrote. */
async function run(root: string, ...argv: string[]): Promise<IOutput> {
  const out = path.join(root, "out.json");
  fs.rmSync(out, { force: true });
  const result = await auditBenchmarkTrace.run([...argv, `--out=${out}`]);
  assert.deepEqual(result, {}, "the command did not return");
  return JSON.parse(fs.readFileSync(out, "utf8")) as IOutput;
}

function numbersOf(suite: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(suite).filter(([, value]) => typeof value === "number"),
  );
}

function standOut(hotspot: IHotspot): Record<string, number> {
  return {
    count: hotspot.count,
    output: hotspot.estimatedOutputTokens,
    exact: hotspot.estimatedExactAvoidableOutputTokens,
    replacement: hotspot.estimatedReplacementSurfaceOutputTokens,
    candidate: hotspot.estimatedCandidateOverfetchTokens,
  };
}

function item(content: object): object {
  return { type: "item.completed", item: content };
}

/** One call of the graph that asks for a trace. */
function trace(request: object, result: string): object {
  return item({
    type: "mcp_tool_call",
    tool: "inspect_typescript_graph",
    arguments: { request: { type: "trace", ...request } },
    result,
  });
}

function turn(
  input: number,
  cached: number,
  output: number,
  reasoning: number,
): object {
  return {
    type: "turn.completed",
    usage: {
      input_tokens: input,
      cached_input_tokens: cached,
      output_tokens: output,
      reasoning_output_tokens: reasoning,
    },
  };
}
