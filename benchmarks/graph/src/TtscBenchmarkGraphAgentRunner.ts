import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { TtscBenchmarkCommandLine } from "./TtscBenchmarkCommandLine.ts";
import { TtscBenchmarkGraph } from "./TtscBenchmarkGraph.ts";
import { TtscBenchmarkGraphAgentLimit } from "./TtscBenchmarkGraphAgentLimit.ts";
import { TtscBenchmarkGraphAgentPlan } from "./TtscBenchmarkGraphAgentPlan.ts";
import { TtscBenchmarkGraphAgentRoot } from "./TtscBenchmarkGraphAgentRoot.ts";
import { TtscBenchmarkGraphArms } from "./TtscBenchmarkGraphArms.ts";
import { TtscBenchmarkGraphBinary } from "./TtscBenchmarkGraphBinary.ts";
import { TtscBenchmarkGraphFixture } from "./TtscBenchmarkGraphFixture.ts";
import { TtscBenchmarkGraphStep } from "./TtscBenchmarkGraphStep.ts";
import { TtscBenchmarkGraphToolServer } from "./TtscBenchmarkGraphToolServer.ts";
import type { ITtscBenchmarkAgentSample } from "./structures/ITtscBenchmarkAgentSample.ts";
import type { ITtscBenchmarkGraphAgent } from "./structures/ITtscBenchmarkGraphAgent.ts";
import type { ITtscBenchmarkGraphAgentHost } from "./structures/ITtscBenchmarkGraphAgentHost.ts";
import type { ITtscBenchmarkGraphAgentPlan } from "./structures/ITtscBenchmarkGraphAgentPlan.ts";
import type { ITtscBenchmarkGraphAgentReport } from "./structures/ITtscBenchmarkGraphAgentReport.ts";
import type { TtscBenchmarkProcess } from "./structures/TtscBenchmarkProcess.ts";

/**
 * Harness that measures one graph question with one agent.
 *
 * It follows the agent-cost benchmark of codegraph: the agent answers the same
 * question without a graph tool and with one, and the medians of its tokens,
 * tool calls and time are compared. The agent supplies its command line, its
 * configuration and the reader of its stream.
 *
 * A run spends real credits and gives another number each time, so CI never
 * starts one.
 */
export namespace TtscBenchmarkGraphAgentRunner {
  /** What the harness takes from the process that runs it. */
  export interface IHost {
    /** Arguments after the script name. */
    argv: readonly string[];

    /** Variables of the operator. */
    environment: NodeJS.ProcessEnv;

    /** Home of the operator, which holds the logins. */
    home: string;

    /** Owner of the temporary directory and of the started agents. */
    root: ITtscBenchmarkGraphAgentHost;

    /** Runs the setup and tells the operator what happens. */
    step: Pick<TtscBenchmarkGraphStep, "run" | "say">;
  }

  /**
   * Runs the harness from its options to its report.
   *
   * A refused option stops it before it removes the last report. An error after
   * that leaves the temporary directory to the end of the process, where
   * {@link TtscBenchmarkGraphAgentRoot} removes it.
   *
   * @param agent Agent that answers.
   * @param host Process that runs the harness; the current one by default.
   */
  export async function main(
    agent: ITtscBenchmarkGraphAgent,
    host: IHost = hostOf(agent),
  ): Promise<void> {
    const options = TtscBenchmarkCommandLine.parse(host.argv, {
      values: [
        ...TtscBenchmarkGraphAgentPlan.OPTIONS,
        `${agent.program}-run-timeout-ms`,
        ...agent.options,
      ],
    }).values;
    const { environment, step } = host;
    const plan = TtscBenchmarkGraphAgentPlan.read(agent, options, environment);
    const configuration = agent.configure(options, environment);
    const limit: number = TtscBenchmarkGraphAgentLimit.read(
      agent.program,
      options,
      environment,
    );
    fs.rmSync(plan.reportFile, { force: true });
    fs.rmSync(plan.traceDirectory, { recursive: true, force: true });
    fs.mkdirSync(plan.traceDirectory, { recursive: true });

    const root = new TtscBenchmarkGraphAgentRoot(
      agent.program,
      limit,
      host.root,
    );
    const server: ITtscBenchmarkGraphAgent.IServer | undefined =
      plan.arms.includes("graph")
        ? {
            tool: plan.tool,
            command: TtscBenchmarkGraphToolServer.of(
              {
                ...plan,
                harness: agent.harness,
                options,
                build: () =>
                  TtscBenchmarkGraphBinary.build({
                    directory: root.path,
                    logDirectory: plan.traceDirectory,
                    step,
                  }),
              },
              { env: environment, platform: process.platform },
            ),
          }
        : undefined;
    prepare(plan, step);

    const ask = Object.fromEntries(
      plan.arms.map((arm) => [
        arm,
        configuration.open({
          arm,
          root,
          plan,
          effort: EFFORT,
          server: arm === "graph" ? server : undefined,
          home: host.home,
          environment,
        }),
      ]),
    );
    step.say(
      `graph A/B on ${plan.repo}: ${agent.harness}, model ${plan.model} (effort ${EFFORT}), ${plan.runs} run(s) x ${plan.arms.join(" and ")}` +
        (plan.provenance.promptId
          ? `, prompt ${plan.provenance.promptId}`
          : "") +
        `, fixture ${plan.branch}`,
    );
    step.say(`Q: ${plan.question}`);
    const samples = await TtscBenchmarkGraphArms.measure({
      ...plan,
      answer: async ({ arm, run, prompt }) => {
        const name: string = `${arm}-run-${run}`;
        const start: number = performance.now();
        const result = await ask[arm]!({ name, prompt });
        const elapsedMs: number = Math.round(performance.now() - start);
        writeTrace(path.join(plan.traceDirectory, name), result);
        const sample = agent.parse(result, elapsedMs);
        // A system that lacks memory or processes refuses one start, and the
        // samples of the other agents are paid already.
        return result.error === undefined
          ? sample
          : { ...sample, ok: false, error: result.error.message };
      },
      say: (line) => step.say(line),
    });
    step.say(`median of ${plan.runs} run(s), ${agent.harness}/${plan.model}:`);
    for (const line of TtscBenchmarkGraphArms.compare(plan.arms, samples))
      step.say(line);

    const report: ITtscBenchmarkGraphAgentReport = {
      harness: agent.harness,
      tool: plan.tool,
      toolSetupMs: plan.toolSetupMs,
      ...configuration.report,
      repo: plan.repo,
      fixtureBranch: plan.branch,
      repoDir: plan.directory,
      model: plan.model,
      effort: EFFORT,
      modelVersion: modelVersionOf(samples),
      ...plan.provenance,
      promptFamily: plan.promptFamily,
      daemon: false,
      runs: plan.runs,
      question: plan.question,
      traceDir: plan.traceDirectory,
      samples,
    };
    fs.mkdirSync(path.dirname(plan.reportFile), { recursive: true });
    fs.writeFileSync(plan.reportFile, `${JSON.stringify(report, null, 2)}\n`);
    root.close();
  }

  /** Reasoning effort of every run. */
  const EFFORT = "high";

  function hostOf(agent: ITtscBenchmarkGraphAgent): IHost {
    return {
      argv: process.argv.slice(2),
      environment: process.env,
      home: os.homedir(),
      root: TtscBenchmarkGraphAgentRoot.HOST,
      step: new TtscBenchmarkGraphStep(agent.program),
    };
  }

  /**
   * Clones a missing checkout, and installs into it for the graph arm.
   *
   * An existing checkout keeps its state, because the operator or the runner has
   * prepared it. The baseline arm reads files and needs no dependencies.
   */
  function prepare(
    plan: ITtscBenchmarkGraphAgentPlan,
    step: Pick<TtscBenchmarkGraphStep, "run" | "say">,
  ): void {
    const fixture: TtscBenchmarkGraphFixture.ICheckout = {
      name: plan.repo,
      project: {
        sourceRepo: TtscBenchmarkGraph.PROJECTS[plan.repo].sourceRepo,
        sourceBranch: plan.branch,
      },
      directory: plan.directory,
      logDirectory: plan.traceDirectory,
      step,
    };
    if (!fs.existsSync(plan.directory))
      TtscBenchmarkGraphFixture.clone(fixture);
    if (!plan.arms.includes("graph")) return;
    const tsconfig: string = path.join(plan.directory, plan.tsconfig);
    if (plan.tool === "ttsc-graph" && !fs.existsSync(tsconfig))
      throw new Error(`missing tsconfig: ${tsconfig}`);
    if (plan.install) TtscBenchmarkGraphFixture.install(fixture);
  }

  /** Keeps what one run printed. A repeated run replaces the failed one. */
  function writeTrace(
    base: string,
    { stderr, stdout }: TtscBenchmarkProcess.ISpawnResult,
  ): void {
    fs.writeFileSync(`${base}.stream.jsonl`, stdout);
    const log: string = `${base}.stderr.log`;
    if (stderr) fs.writeFileSync(log, stderr);
    else fs.rmSync(log, { force: true });
  }

  function modelVersionOf(
    samples: Readonly<
      Record<ITtscBenchmarkAgentSample.Arm, ITtscBenchmarkAgentSample[]>
    >,
  ): string | undefined {
    return [...samples.baseline, ...samples.graph].find(
      (sample) => sample.modelVersion !== undefined,
    )?.modelVersion;
  }
}
