import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../utils/src/TestProject";
import {
  type IBenchmarkCommandResult,
  runBenchmarkCommand,
} from "./runBenchmarkCommand";

/** The numbers of one audited run that the trace cases compare. */
export interface IBenchmarkTraceAudit {
  usage: Record<string, unknown>;
  tools: {
    exactAvoidableOutputTokens: number;
    candidateOverfetchTokens: number;
    promptReplayExposure: {
      allToolOutputPromptReplayTokens: number;
      exactAvoidablePromptReplayTokens: number;
      candidateOverfetchPromptReplayTokens: number;
    };
    calls: { estimatedOutputTokens: number }[];
  };
}

/**
 * Audits the authored trace of one Codex run with the benchmark's own command.
 *
 * @param events Events of the trace.
 */
export async function auditBenchmarkTrace(
  events: object[],
): Promise<IBenchmarkTraceAudit> {
  const report = auditBenchmarkTrace.write(
    TestProject.tmpdir("audit-"),
    events,
  );
  const out = path.join(path.dirname(report), "audit.json");
  const result = await auditBenchmarkTrace.run([
    `--report=${report}`,
    `--out=${out}`,
    "--baseline=none",
  ]);
  if (result?.error !== undefined) throw new Error(result.error);
  return JSON.parse(fs.readFileSync(out, "utf8")).cells[0].runsDetail[0];
}
export namespace auditBenchmarkTrace {
  /** Writes the report and the trace of one cell, and returns the report. */
  export function write(root: string, events: object[]): string {
    fs.writeFileSync(
      path.join(root, "graph-run-1.stream.jsonl"),
      events.map((event) => JSON.stringify(event)).join("\n"),
    );
    const report = path.join(root, "cell.raw.json");
    fs.writeFileSync(
      report,
      JSON.stringify({
        traceDir: root,
        repo: "vue",
        tool: "ttsc-graph",
        model: "codex-gpt",
        effort: "high",
      }),
    );
    return report;
  }

  /** Runs the audit command as its executable does. */
  export function run(
    argv: string[],
  ): Promise<IBenchmarkCommandResult | undefined> {
    return runBenchmarkCommand(
      new URL(
        "../../../../benchmarks/graph/src/TtscBenchmarkGraphTraceAuditor.ts",
        import.meta.url,
      ),
      "TtscBenchmarkGraphTraceAuditor",
      argv,
      ["executable"],
    );
  }
}
