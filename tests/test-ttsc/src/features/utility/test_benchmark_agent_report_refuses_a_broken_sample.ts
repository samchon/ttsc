import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TtscBenchmarkGraphAgentReport } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphAgentReport.ts";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies an agent report with one broken field is refused (#3911).
 *
 * 1. Read a report with every field, and one with the required fields alone.
 * 2. Break each field of the report and of a sample in turn.
 * 3. Read a file that was cut short.
 *
 * @evidence contracts/testing.md#behavioral-verification The runner, the suite and the publisher read each report through this function before they publish it.
 * @evidence contracts/testing.md#independent-expectations The names and types are those that both harnesses write. The case spells them out and derives none from the reader.
 * @evidence contracts/testing.md#distinguishing-cases Each broken report differs from a valid one in one field, so a check that forgets a field accepts exactly that row.
 * @evidence contracts/testing.md#execution-ownership The case owns a temporary folder with one file.
 */
export function test_benchmark_agent_report_refuses_a_broken_sample(): void {
  const failures = new TestFailureLedger();
  const file = path.join(TestProject.tmpdir("agent-report-"), "report.json");
  const read = (value: unknown) => {
    fs.writeFileSync(file, JSON.stringify(value));
    return TtscBenchmarkGraphAgentReport.read(file);
  };
  const required = {
    tokens: 1,
    tools: 1,
    shell: 1,
    web: 0,
    graph: 0,
    durMs: 1,
    ok: true,
    answer: "",
    error: "",
    shellCommands: ["ls"],
  };
  const usage = { input: 1, cachedInput: 0, output: 1, reasoning: 0 };
  const optional = {
    cached: 1,
    reasoning: 1,
    turns: 1,
    reads: 1,
    grep: 1,
    other: 1,
    sourceTouches: 1,
    shellSource: 1,
    cost: 1,
    run: 1,
    attempts: 1,
    modelVersion: "claude-opus-4-8",
    promptId: "vue-common-v1",
    questionSha256: "00",
    types: { Bash: 1 },
    usage: [usage],
  };
  const sample = { ...required, ...optional };
  const samples = { baseline: [required], graph: [sample] };
  const report = {
    tool: "codegraph",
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
    samples,
  };
  failures.row("a report with every field", () =>
    assert.deepEqual(read(report), report),
  );
  failures.row("a report with samples alone", () =>
    assert.deepEqual(read({ samples }), { samples }),
  );

  const refuse = (name: string, value: unknown) =>
    failures.row(`${name} was accepted`, () =>
      assert.throws(() => read(value), {
        name: "TypeError",
        message: `invalid graph agent report: ${file}`,
      }),
    );
  for (const key of Object.keys(report))
    refuse(`a broken ${key} of the report`, { ...report, [key]: [] });
  for (const arm of ["baseline", "graph"]) {
    refuse(`a report without ${arm}`, {
      ...report,
      samples: { ...samples, [arm]: undefined },
    });
    for (const key of Object.keys(sample))
      refuse(`a broken ${key} in ${arm}`, {
        ...report,
        samples: { ...samples, [arm]: [{ ...sample, [key]: null }] },
      });
    for (const key of Object.keys(required))
      refuse(`a missing ${key} in ${arm}`, {
        ...report,
        samples: { ...samples, [arm]: [{ ...sample, [key]: undefined }] },
      });
  }
  for (const [name, broken] of Object.entries({
    "a command that is no text": { shellCommands: [1] },
    "a count that is no number": { types: { Bash: "1" } },
    "a turn without a field": { usage: [{ ...usage, output: undefined }] },
  }))
    refuse(name, {
      ...report,
      samples: { ...samples, graph: [{ ...sample, ...broken }] },
    });

  failures.row("a report cut short", () => {
    fs.writeFileSync(file, JSON.stringify(report).slice(0, -1));
    assert.throws(() => TtscBenchmarkGraphAgentReport.read(file), {
      name: "TypeError",
      message: `invalid graph agent report: ${file}`,
    });
  });
  failures.throwIfFailed("the reader accepts broken agent reports");
}
