import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TtscBenchmarkGraphAgentModel } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphAgentModel.ts";
import { TtscBenchmarkGraphWebsiteCell } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphWebsiteCell.ts";
import { TtscBenchmarkGraphWebsiteReport } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphWebsiteReport.ts";
import type { ITtscBenchmarkAgentSample } from "../../../../../benchmarks/graph/src/structures/ITtscBenchmarkAgentSample.ts";
import type { ITtscBenchmarkGraphWebsiteAgentCell } from "../../../../../benchmarks/graph/src/structures/ITtscBenchmarkGraphWebsiteAgentCell.ts";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the rules by which a measured cell reaches the website (#3911).
 *
 * The runner, the suite and the publisher write the same file. A rule that one
 * of them reads differently publishes another cell for the same run.
 *
 * 1. Make cells from reports that name everything, little, and the baseline
 *    alone.
 * 2. Name models of both agents by alias, by version and by size.
 * 3. Add a cell, remeasure it, and offer it again with fewer samples.
 * 4. Open a published report with an older cell, with a broken one, and anew.
 *
 * @evidence contracts/testing.md#behavioral-verification All three programs publish the cells that these functions return, into the file they open.
 * @evidence contracts/testing.md#independent-expectations The names are those of the published cells. The baseline arm holds no comparator, and a setup time holds until it is measured again.
 * @evidence contracts/testing.md#distinguishing-cases Codex ran a model whose name tells nothing of Codex. The thinner cell differs in one arm only, and the older cell lacks what today's cells carry.
 * @evidence contracts/testing.md#execution-ownership The case passes authored reports and owns a temporary folder. It starts no agent.
 */
export function test_benchmark_publishers_share_the_rules_of_a_cell(): void {
  const failures = new TestFailureLedger();
  const sample = (
    ok: boolean,
    tokens: number = 10,
  ): ITtscBenchmarkAgentSample => ({
    ok,
    tokens,
    tools: 1,
    shell: 2,
    web: 0,
    graph: 3,
    shellCommands: ["cat private.ts"],
    durMs: 4,
    answer: "private",
    error: "",
    run: 5,
  });
  const counters = { tokens: 10, tools: 1, shell: 2, web: 0, graph: 3 };
  const published = { ...counters, durMs: 4, run: 5 };

  failures.row("a report that names everything", () =>
    assert.deepEqual(
      TtscBenchmarkGraphWebsiteCell.of(
        {
          tool: "ttsc-graph",
          toolSetupMs: 1,
          repo: "vue",
          fixtureBranch: "graph",
          model: "opus",
          modelVersion: "claude-opus-4-8",
          effort: "high",
          promptId: "vue-common-v1",
          promptFamily: "common",
          question: "How?",
          questionSha256: "00",
          daemon: false,
          runs: 1,
          samples: {
            baseline: [sample(false), sample(true, 0)],
            graph: [sample(true)],
          },
        },
        {
          harness: "claude-code",
          tool: "codegraph",
          toolSetupMs: 7,
          repo: "rxjs",
          fixtureBranch: "other",
          promptFamily: "dedicated",
          model: "sonnet",
        },
      ),
      {
        harness: "claude-code",
        tool: "codegraph",
        toolSetupMs: 7,
        repo: "vue",
        fixtureBranch: "graph",
        model: "claude-code-opus",
        modelVersion: "claude-opus-4-8",
        effort: "high",
        promptId: "vue-common-v1",
        promptFamily: "common",
        question: "How?",
        questionSha256: "00",
        daemon: false,
        runs: 1,
        samples: { baseline: [], graph: [published] },
      },
    ),
  );
  failures.row("a report that names little", () =>
    assert.deepEqual(
      TtscBenchmarkGraphWebsiteCell.of(
        { model: "o3", samples: { baseline: [], graph: [sample(true)] } },
        { harness: "codex", repo: "vue" },
      ),
      {
        harness: "codex",
        tool: "ttsc-graph",
        repo: "vue",
        model: "codex-o3",
        daemon: false,
        samples: { baseline: [], graph: [published] },
      },
    ),
  );
  failures.row("a report of the baseline alone", () =>
    assert.equal(
      TtscBenchmarkGraphWebsiteCell.of(
        {
          tool: "ttsc-graph",
          repo: "vue",
          samples: { baseline: [sample(true)], graph: [] },
        },
        { harness: "codex" },
      ).tool,
      "baseline",
    ),
  );

  const names: [
    harness: ITtscBenchmarkGraphWebsiteAgentCell.Harness,
    model: string,
    label: string,
    version?: string,
  ][] = [
    ["claude-code", "sonnet", "claude-code-sonnet"],
    ["claude-code", "claude-sonnet-5", "claude-code-sonnet", "claude-sonnet-5"],
    ["claude-code", "opus", "claude-code-opus"],
    ["claude-code", "claude-opus-4-8", "claude-code-opus", "claude-opus-4-8"],
    ["claude-code", "haiku", "claude-code-haiku"],
    ["claude-code", "claude-haiku-5-5", "claude-code-haiku", "claude-haiku-5-5"],
    ["codex", "gpt-5.5", "codex-gpt", "gpt-5.5"],
    ["codex", "gpt-5.4-mini", "codex-gpt-mini", "gpt-5.4-mini"],
    ["codex", "gpt-5.6-terra", "codex-gpt-terra", "gpt-5.6-terra"],
    ["codex", "o3", "codex-o3"],
    ["codex", "codex-gpt-mini", "codex-gpt-mini"],
  ];
  for (const [harness, model, label, version] of names)
    failures.row(`the names of ${model} in ${harness}`, () =>
      assert.deepEqual(
        [
          TtscBenchmarkGraphAgentModel.label(harness, model),
          TtscBenchmarkGraphAgentModel.versionId(model),
        ],
        [label, version],
      ),
    );

  const cell = (
    baseline: number,
    graph: number,
    metadata: Record<string, unknown> = {},
  ): ITtscBenchmarkGraphWebsiteAgentCell.IStored => ({
    harness: "codex",
    tool: "codegraph",
    repo: "vue",
    model: "codex-gpt",
    samples: {
      baseline: Array<unknown>(baseline).fill({ tokens: 1 }),
      graph: Array<unknown>(graph).fill({ tokens: 1 }),
    },
    ...metadata,
  });
  failures.row("a cell measured again", () => {
    const { upsert } = TtscBenchmarkGraphWebsiteCell;
    const other = cell(1, 1, { promptId: "vue-common-v1" });
    const old = cell(2, 2, { toolSetupMs: 7, recountIssue: 1 });
    const cells = [other];
    upsert(cells, old);
    upsert(cells, cell(3, 1));
    upsert(cells, cell(1, 3));
    assert.deepEqual(cells, [other, old], "a thinner cell stays out");
    upsert(cells, cell(2, 3));
    assert.deepEqual(cells, [other, cell(2, 3, { toolSetupMs: 7 })]);
  });

  failures.row("the published report", () => {
    const { write } = TtscBenchmarkGraphWebsiteReport;
    const file = path.join(TestProject.tmpdir("graph-report-"), "graph.json");
    const open = (reset?: boolean) => {
      const { generatedAt, ...rest } = TtscBenchmarkGraphWebsiteReport.open(
        file,
        reset,
      );
      assert.equal(new Date(generatedAt).toISOString(), generatedAt);
      return rest;
    };
    assert.deepEqual(open(), {
      schemaVersion: 1,
      structural: null,
      agent: { cells: [] },
    });

    const older = { harness: "codex", repo: "vue", model: "codex-gpt" };
    const document = {
      structural: { nodes: 1 },
      index: { cells: [2] },
      agent: { cells: [older] },
    };
    write(file, document);
    assert.deepEqual(open(), { schemaVersion: 1, ...document });
    assert.deepEqual(open(true), {
      schemaVersion: 1,
      ...document,
      agent: { cells: [] },
    });

    for (const broken of [
      { ...older, harness: "claude" },
      { ...older, repo: "unknown" },
      { ...older, tool: 1 },
      { ...older, samples: { graph: {} } },
    ]) {
      write(file, { ...document, agent: { cells: [older, broken] } });
      assert.throws(
        () => open(),
        { message: `invalid graph website report: ${file}` },
        JSON.stringify(broken),
      );
      assert.deepEqual(open(true).agent.cells, []);
    }
    assert.ok(fs.readFileSync(file, "utf8").endsWith("}\n"));
  });
  failures.throwIfFailed("the rules of a published cell differ");
}
