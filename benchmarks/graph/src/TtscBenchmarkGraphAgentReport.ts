import fs from "node:fs";

import { TtscBenchmarkGraphAgentSample } from "./TtscBenchmarkGraphAgentSample.ts";
import { TtscBenchmarkObject } from "./TtscBenchmarkObject.ts";
import type { ITtscBenchmarkGraphAgentReport } from "./structures/ITtscBenchmarkGraphAgentReport.ts";

/** Reader of the report that the harness of an agent writes. */
export namespace TtscBenchmarkGraphAgentReport {
  /** Reads one report, and refuses a file that holds something else. */
  export function read(file: string): ITtscBenchmarkGraphAgentReport {
    const text = fs.readFileSync(file, "utf8");
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch (cause) {
      throw new TypeError(`invalid graph agent report: ${file}`, { cause });
    }
    if (!is(value)) throw new TypeError(`invalid graph agent report: ${file}`);
    return value;
  }

  /** Tells whether a value is a complete agent report. */
  export function is(value: unknown): value is ITtscBenchmarkGraphAgentReport {
    if (
      !TtscBenchmarkObject.isRecord(value) ||
      !TtscBenchmarkObject.isRecord(value.samples)
    )
      return false;
    const optional = (key: string, type: "boolean" | "number" | "string") =>
      value[key] === undefined || typeof value[key] === type;
    return (
      [
        "effort",
        "fixtureBranch",
        "harness",
        "model",
        "modelVersion",
        "promptFamily",
        "promptId",
        "question",
        "questionSha256",
        "repo",
        "repoDir",
        "tool",
        "traceDir",
      ].every((key) => optional(key, "string")) &&
      ["claudeStartupGraceMs", "runs", "toolSetupMs"].every((key) =>
        optional(key, "number"),
      ) &&
      optional("daemon", "boolean") &&
      [value.samples.baseline, value.samples.graph].every(
        (arm) =>
          Array.isArray(arm) && arm.every(TtscBenchmarkGraphAgentSample.is),
      )
    );
  }
}
