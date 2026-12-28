import { TestFailureLedger, TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { TtscBenchmarkConstant } from "../../../../../benchmarks/graph/src/TtscBenchmarkConstant.ts";
import { TtscBenchmarkGraphAgentPlan } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphAgentPlan.ts";

/**
 * Verifies both agent harnesses of the graph benchmark read one plan from the
 * same options (#3934).
 *
 * 1. Read the plan of a prompt of the manifest without any other option.
 * 2. Change one option or variable at a time, and compare the part it decides.
 * 3. Refuse every value that would measure something else in silence.
 *
 * @evidence contracts/testing.md#behavioral-verification Both harnesses take everything they share from this plan, before they start or remove anything.
 * @evidence contracts/testing.md#independent-expectations The benchmark's manual names the defaults. The digest is computed here from the bytes of the question.
 * @evidence contracts/testing.md#distinguishing-cases An option beats the prompt, and the prompt beats the project. A concurrency of zero is no limit. A mistyped number was taken for no limit, two tools at once for the first one, and a question of the operator for the prompt beside it (#3955).
 * @evidence contracts/testing.md#execution-ownership The case passes its own options and variables, reads the questions of this repository and starts nothing.
 */
export function test_benchmark_agent_plans_are_read_by_one_rule(): void {
  const failures = new TestFailureLedger();
  const agent = { model: "sonnet", report: "agent-ab-report.json" };
  const read = (
    options: Record<string, string>,
    environment: NodeJS.ProcessEnv = {},
  ) => TtscBenchmarkGraphAgentPlan.read(agent, options, environment);
  const prompt = { "prompt-id": "zod-common-v1" };
  const bytes = fs.readFileSync(
    path.join(TtscBenchmarkConstant.QUESTIONS_ROOT, "common.md"),
  );
  const question = bytes.toString("utf8").trim();
  const work = path.join(TtscBenchmarkConstant.ROOT, ".work", "graph");

  failures.row("a prompt alone", () =>
    assert.deepEqual(read(prompt), {
      repo: "zod",
      branch: "graph",
      directory: path.join(os.tmpdir(), "graph-corpus", "zod@graph"),
      tsconfig: "tsconfig.graph.json",
      install: true,
      question,
      provenance: {
        promptId: "zod-common-v1",
        questionSha256: crypto.createHash("sha256").update(bytes).digest("hex"),
      },
      promptFamily: "common",
      model: "sonnet",
      arms: ["baseline", "graph"],
      tool: "ttsc-graph",
      toolSetupMs: undefined,
      runs: 2,
      retries: 4,
      concurrency: Infinity,
      reportFile: path.join(work, "agent-ab-report.json"),
      traceDirectory: path.join(work, "agent-ab-report.traces"),
    }),
  );
  failures.row("a question of the operator", () => {
    const plan = read({ question: "Why?" });
    assert.deepEqual(
      [plan.repo, plan.question, plan.provenance, plan.promptFamily],
      ["excalidraw", "Why?", {}, "custom"],
    );
  });

  const checkout = TestProject.tmpdir("checkout-");
  const report = path.join(checkout, "cell.raw.json");
  for (const [name, options, environment, expected] of [
    ["a branch", { "fixture-branch": "ttsc" }, {}, { branch: "ttsc" }],
    [
      "a corpus",
      { corpus: checkout, "fixture-branch": "ttsc" },
      {},
      { directory: path.join(checkout, "zod@ttsc") },
    ],
    [
      "a prepared checkout",
      { corpus: "elsewhere", "repo-dir": checkout },
      {},
      { directory: checkout },
    ],
    ["a tsconfig", { tsconfig: "own.json" }, {}, { tsconfig: "own.json" }],
    ["no install", { "no-install": "1" }, {}, { install: false }],
    ["an install", { "no-install": "0" }, {}, { install: true }],
    ["a model", { model: "opus" }, {}, { model: "opus" }],
    ["the baseline arm", { arm: "baseline" }, {}, { arms: ["baseline"] }],
    ["the graph arm", { arm: "graph" }, {}, { arms: ["graph"] }],
    ["both arms", { arm: "both" }, {}, { arms: ["baseline", "graph"] }],
    ["codegraph", { cg: "1" }, {}, { tool: "codegraph" }],
    ["codebase-memory", { cbm: "true" }, {}, { tool: "codebase-memory" }],
    ["serena", { serena: "yes", cg: "0" }, {}, { tool: "serena" }],
    [
      "the time of a setup",
      { "tool-setup-ms": "812.5" },
      {},
      { toolSetupMs: 812.5 },
    ],
    ["runs", { runs: "7" }, {}, { runs: 7 }],
    ["no retry", { "max-run-retries": "0" }, {}, { retries: 0 }],
    ["a limit", {}, { TTSC_BENCH_CONCURRENCY: "3" }, { concurrency: 3 }],
    [
      "a limit of zero",
      {},
      { TTSC_BENCH_CONCURRENCY: "0" },
      { concurrency: Infinity },
    ],
    [
      "an empty limit",
      {},
      { TTSC_BENCH_CONCURRENCY: "" },
      { concurrency: Infinity },
    ],
    [
      "a report",
      { report },
      {},
      {
        reportFile: report,
        traceDirectory: path.join(checkout, "cell.raw.traces"),
      },
    ],
    [
      "a trace directory",
      { report, "trace-dir": checkout },
      {},
      { reportFile: report, traceDirectory: checkout },
    ],
  ] as const)
    failures.row(name, () =>
      assert.deepEqual(read({ ...prompt, ...options }, environment), {
        ...read(prompt),
        ...expected,
      }),
    );

  for (const [options, environment, message] of [
    [{}, {}, /^benchmark question required; /],
    [
      { ...prompt, repo: "toString" },
      {},
      /^unknown --repo toString; choose excalidraw \| vscode/,
    ],
    [
      { ...prompt, question: "Why?" },
      {},
      /^--question cannot be combined with --prompt-id or --prompt-family$/,
    ],
    [
      { "prompt-family": "common", question: "Why?" },
      {},
      /^--question cannot be combined with .* or --prompt-family$/,
    ],
    [
      { ...prompt, "fixture-branch": "main" },
      {},
      /^--fixture-branch must be one of graph, ttsc, ttsc-lint$/,
    ],
    [
      { ...prompt, "repo-dir": path.join(checkout, "missing") },
      {},
      /^--repo-dir does not exist: .*missing$/,
    ],
    [
      { ...prompt, arm: "none" },
      {},
      /^--arm must be baseline \| graph \| both, got none$/,
    ],
    [
      { ...prompt, cg: "1", serena: "1" },
      {},
      /^--cg, --cbm, and --serena cannot be combined$/,
    ],
    [{ ...prompt, runs: "0" }, {}, /^--runs must be greater than zero$/],
    [
      { ...prompt, "max-run-retries": "-1" },
      {},
      /^--max-run-retries must be a non-negative integer$/,
    ],
    [
      { ...prompt, "tool-setup-ms": "soon" },
      {},
      /^--tool-setup-ms must be a number of milliseconds$/,
    ],
    [
      prompt,
      { TTSC_BENCH_CONCURRENCY: "four" },
      /^TTSC_BENCH_CONCURRENCY must be a non-negative integer$/,
    ],
  ] as const)
    failures.row(message.source, () =>
      assert.throws(() => read(options, environment), { message }),
    );
  failures.throwIfFailed("a harness measures another plan");
}
