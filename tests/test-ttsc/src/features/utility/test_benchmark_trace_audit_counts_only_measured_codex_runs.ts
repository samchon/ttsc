import { TestFailureLedger, TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { auditBenchmarkTrace } from "../../internal/auditBenchmarkTrace";

/**
 * Verifies the audit takes its medians and savings only from runs of Codex that
 * measured something (#3944).
 *
 * A failed run and a run of Claude Code have no `turn.completed`. Each entered as
 * a run of 0 tokens, and the audit printed a saving of 100 %.
 *
 * 1. Audit a folder with a cell of three runs, one of them failed, a cell whose
 *    only run failed, and a cell of Claude Code.
 * 2. Audit the suite report of the same cells, and the cell of Claude Code alone.
 * 3. Compare an audit of older rules with the new one, by its file and by its
 *    folder.
 *
 * @evidence contracts/testing.md#behavioral-verification The case runs the audit command and reads the file that an operator reads.
 * @evidence contracts/testing.md#independent-expectations Two measured runs of 100 and 300 tokens have the median 200, against a baseline of 400.
 * @evidence contracts/testing.md#distinguishing-cases The failed run is the cheapest, so it would move the median. It called no tool, and the count of such runs must still hold it. The old audit names other numbers than its reports give.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary folder and starts no process.
 */
export async function test_benchmark_trace_audit_counts_only_measured_codex_runs(): Promise<void> {
  const failures = new TestFailureLedger();
  const root = TestProject.tmpdir("audit-measured-");
  const cell = { tool: "ttsc-graph", model: "gpt", effort: "high" };
  const write = (
    repo: string,
    harness: string | undefined,
    runs: { ok: boolean; tokens: number }[],
  ) => {
    const traceDir = path.join(root, repo);
    fs.mkdirSync(traceDir);
    runs.forEach(({ tokens }, index) =>
      fs.writeFileSync(
        path.join(traceDir, `graph-run-${index + 1}.stream.jsonl`),
        tokens === 0
          ? ""
          : JSON.stringify({
              type: "turn.completed",
              usage: { input_tokens: tokens, output_tokens: 0 },
            }),
      ),
    );
    const report = path.join(root, `${repo}.raw.json`);
    fs.writeFileSync(
      report,
      JSON.stringify({
        ...cell,
        harness,
        repo,
        traceDir,
        samples: {
          baseline: [],
          graph: runs.map((sample, index) => ({ ...sample, run: index + 1 })),
        },
      }),
    );
    return { harness, report };
  };
  const cells = [
    write("mixed", "codex", [
      { ok: true, tokens: 100 },
      { ok: false, tokens: 0 },
      { ok: true, tokens: 300 },
    ]),
    write("failed", undefined, [{ ok: false, tokens: 0 }]),
    write("claude", "claude-code", [{ ok: true, tokens: 0 }]),
  ];
  const suite = path.join(root, "report.json");
  fs.writeFileSync(suite, JSON.stringify({ cells }));
  const baseline = path.join(root, "baseline.json");
  fs.writeFileSync(
    baseline,
    JSON.stringify({
      agent: {
        cells: ["mixed", "failed", "claude"].map((repo) => ({
          ...cell,
          repo,
          tool: "baseline",
          samples: { baseline: [{ tokens: 400 }] },
        })),
      },
    }),
  );
  const out = path.join(root, "out.json");
  const run = async (...argv: string[]): Promise<any> => {
    fs.rmSync(out, { force: true });
    const result = await auditBenchmarkTrace.run([
      ...argv,
      `--baseline=${baseline}`,
      `--out=${out}`,
    ]);
    assert.deepEqual(result, {}, "the command did not return");
    return JSON.parse(fs.readFileSync(out, "utf8"));
  };

  for (const [name, selection] of [
    ["a folder of cells", `--dir=${root}`],
    ["a suite report", `--report=${suite}`],
  ] as const)
    await failures.rowAsync(name, async () => {
      const audit = await run(selection);
      assert.deepEqual(
        audit.cells
          .map((audited: any) => [
            audited.repo,
            audited.runs,
            audited.failedRuns,
            audited.summary.medianTokens,
            audited.savingsVsBaseline?.tokens.savedPct,
          ])
          .sort(),
        [
          ["failed", 1, 1, 0, undefined],
          ["mixed", 3, 1, 200, 50],
        ],
      );
      const { suite: sums } = audit;
      assert.deepEqual(
        [
          sums.cells,
          sums.runs,
          sums.failedRuns,
          sums.medianTokens,
          sums.comparableBaselineCells,
          sums.medianTokensSavedPctVsBaseline,
          sums.graphArmRunsWithoutMcp,
        ],
        [2, 4, 2, 200, 1, 50, 4],
      );
    });

  await failures.rowAsync("a cell of Claude Code alone", async () => {
    const result = await auditBenchmarkTrace.run([
      `--report=${cells[2]!.report}`,
      `--baseline=${baseline}`,
    ]);
    assert.match(result?.error ?? "accepted", /no Codex cell to audit/);
  });

  await failures.rowAsync("an audit of older rules", async () => {
    const audit = await run(`--dir=${root}`);
    const folder = path.join(root, "older");
    const older = path.join(folder, "codex-trace-audit.json");
    fs.mkdirSync(folder);
    fs.writeFileSync(
      older,
      JSON.stringify({
        ...audit,
        schemaVersion: 1,
        suite: { ...audit.suite, medianTokens: 1 },
      }),
    );
    fs.copyFileSync(suite, path.join(folder, "report.json"));
    const { rows } = await run(`--compare=${older},${folder}`);
    assert.deepEqual(
      rows.map(({ medianTokens }: any) => medianTokens),
      [200, 200],
    );
  });
  failures.throwIfFailed("the audit counts a run that measured nothing");
}
