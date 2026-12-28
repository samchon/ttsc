import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { TtscBenchmarkConstant } from "./TtscBenchmarkConstant.ts";
import { TtscBenchmarkGraph } from "./TtscBenchmarkGraph.ts";
import { TtscBenchmarkGraphQuestion } from "./TtscBenchmarkGraphQuestion.ts";
import { TtscBenchmarkNumber } from "./TtscBenchmarkNumber.ts";
import type { ITtscBenchmarkAgentSample } from "./structures/ITtscBenchmarkAgentSample.ts";
import type { ITtscBenchmarkGraphAgent } from "./structures/ITtscBenchmarkGraphAgent.ts";
import type { ITtscBenchmarkGraphAgentPlan } from "./structures/ITtscBenchmarkGraphAgentPlan.ts";
import { ITtscBenchmarkGraphWebsiteAgentCell } from "./structures/ITtscBenchmarkGraphWebsiteAgentCell.ts";

/** Reads what the operator of an agent harness wants to measure. */
export namespace TtscBenchmarkGraphAgentPlan {
  /** Option names that every agent harness has. Each takes a value. */
  export const OPTIONS = [
    "arm",
    "cbm",
    "cbm-binary",
    "cbm-cache-dir",
    "cg",
    "corpus",
    "fixture-branch",
    "max-run-retries",
    "model",
    "no-install",
    "prompt-family",
    "prompt-id",
    "question",
    "repo",
    "repo-dir",
    "report",
    "runs",
    "serena",
    "serena-args",
    "serena-command",
    "serena-source",
    "tool-setup-ms",
    "trace-dir",
    "tsconfig",
  ] as const;

  /**
   * Reads and checks the options, before anything is started or removed.
   *
   * @param agent Agent whose defaults apply.
   * @param options Parsed options of the harness by their names.
   * @param environment Variables of the harness.
   */
  export function read(
    agent: Pick<ITtscBenchmarkGraphAgent, "model" | "report">,
    options: Readonly<Record<string, string | undefined>>,
    environment: NodeJS.ProcessEnv,
  ): ITtscBenchmarkGraphAgentPlan {
    // The report would name the prompt of the manifest for another question.
    if (options.question && (options["prompt-id"] || options["prompt-family"]))
      throw new Error(
        "--question cannot be combined with --prompt-id or --prompt-family",
      );
    const asked: TtscBenchmarkGraph.ProjectName | undefined =
      options.repo === undefined ? undefined : repoOf(options.repo);
    const prompt = TtscBenchmarkGraphQuestion.select(options);
    const repo: TtscBenchmarkGraph.ProjectName =
      asked ?? repoOf(prompt?.entry.repo ?? "excalidraw");
    const project = TtscBenchmarkGraph.PROJECTS[repo];
    const question: string | undefined = options.question ?? prompt?.text;
    if (!question)
      throw new Error(
        "benchmark question required; pass --prompt-id, --prompt-family, or --question",
      );
    const branch: string =
      options["fixture-branch"] ??
      prompt?.entry.fixtureBranch ??
      project.sourceBranch;
    if (!BRANCHES.includes(branch))
      throw new Error(
        `--fixture-branch must be one of ${BRANCHES.join(", ")}`,
      );
    const reportFile: string = path.resolve(
      options.report ??
        path.join(TtscBenchmarkConstant.WORK_ROOT, "graph", agent.report),
    );
    return {
      repo,
      branch,
      directory: directoryOf(options, `${repo}@${branch}`),
      tsconfig: options.tsconfig ?? prompt?.entry.tsconfig ?? project.tsconfig,
      install: !isOn(options["no-install"]),
      question,
      provenance:
        prompt === undefined
          ? {}
          : {
              promptId: prompt.entry.id,
              questionSha256: prompt.questionSha256,
            },
      promptFamily: prompt?.entry.family ?? "custom",
      model: options.model ?? agent.model,
      arms: armsOf(options.arm ?? "both"),
      tool: toolOf(options),
      toolSetupMs: setupOf(options["tool-setup-ms"]),
      runs: TtscBenchmarkNumber.parsePositive(options.runs ?? "2", "--runs"),
      retries: TtscBenchmarkNumber.parseNonNegative(
        options["max-run-retries"] ?? "4",
        "--max-run-retries",
      ),
      concurrency:
        TtscBenchmarkNumber.parseNonNegative(
          environment.TTSC_BENCH_CONCURRENCY || "0",
          "TTSC_BENCH_CONCURRENCY",
        ) || Infinity,
      reportFile,
      traceDirectory: path.resolve(
        options["trace-dir"] ??
          path.join(
            path.dirname(reportFile),
            `${path.basename(reportFile, path.extname(reportFile))}.traces`,
          ),
      ),
    };
  }

  /**
   * Branches that a run can measure.
   *
   * `graph` is the one of this benchmark. The others are those of the
   * performance benchmark.
   */
  const BRANCHES: readonly string[] = ["graph", "ttsc", "ttsc-lint"];

  /** Options that put another tool in the place of `ttsc-graph`. */
  const COMPARATORS = [
    ["cg", "codegraph"],
    ["cbm", "codebase-memory"],
    ["serena", "serena"],
  ] as const;

  function repoOf(name: string): TtscBenchmarkGraph.ProjectName {
    if (ITtscBenchmarkGraphWebsiteAgentCell.isRepo(name)) return name;
    throw new Error(
      `unknown --repo ${name}; choose ${Object.keys(TtscBenchmarkGraph.PROJECTS).join(" | ")}`,
    );
  }

  function directoryOf(
    options: Readonly<Record<string, string | undefined>>,
    name: string,
  ): string {
    const prepared: string | undefined = options["repo-dir"];
    if (prepared === undefined)
      return path.resolve(
        options.corpus ?? path.join(os.tmpdir(), "graph-corpus"),
        name,
      );
    const directory: string = path.resolve(prepared);
    if (!fs.existsSync(directory))
      throw new Error(`--repo-dir does not exist: ${directory}`);
    return directory;
  }

  /**
   * Chooses the arms.
   *
   * One arm can run alone, so a baseline is measured once and stands beside
   * every later run of the graph arm.
   */
  function armsOf(name: string): ITtscBenchmarkAgentSample.Arm[] {
    if (name === "both") return ["baseline", "graph"];
    if (name === "baseline" || name === "graph") return [name];
    throw new Error(`--arm must be baseline | graph | both, got ${name}`);
  }

  function toolOf(
    options: Readonly<Record<string, string | undefined>>,
  ): ITtscBenchmarkGraphAgentPlan.Tool {
    const chosen = COMPARATORS.filter(([option]) => isOn(options[option]));
    if (chosen.length > 1)
      throw new Error("--cg, --cbm, and --serena cannot be combined");
    return chosen[0]?.[1] ?? "ttsc-graph";
  }

  function setupOf(value: string | undefined): number | undefined {
    if (value === undefined) return undefined;
    const milliseconds: number = Number(value);
    if (!Number.isFinite(milliseconds) || milliseconds < 0)
      throw new Error("--tool-setup-ms must be a number of milliseconds");
    return milliseconds;
  }

  function isOn(value: string | undefined): boolean {
    return value === "1" || value === "true" || value === "yes";
  }
}
