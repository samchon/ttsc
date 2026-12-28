import { TtscBenchmarkGraph } from "./TtscBenchmarkGraph.ts";
import { TtscBenchmarkGraphAgentSample } from "./TtscBenchmarkGraphAgentSample.ts";
import type { ITtscBenchmarkAgentSample } from "./structures/ITtscBenchmarkAgentSample.ts";
import type { ITtscBenchmarkGraphAgentReport } from "./structures/ITtscBenchmarkGraphAgentReport.ts";

/**
 * Measures the arms of one graph cell, whichever agent answers.
 *
 * The baseline arm has the repository alone, and the graph arm also has the
 * server of one graph tool. Everything else is the same.
 */
export namespace TtscBenchmarkGraphArms {
  /** Samples of both arms; an arm that was not requested is empty. */
  export type Samples = ITtscBenchmarkGraphAgentReport["samples"];

  /** One attempt that the agent shall make. */
  export interface IAttempt {
    /** Arm that the attempt belongs to. */
    arm: ITtscBenchmarkAgentSample.Arm;

    /** One-based number of the run, which a retry keeps. */
    run: number;

    /** Complete prompt, with the line that belongs to the arm. */
    prompt: string;
  }

  /** What to measure, and who answers. */
  export interface IProps {
    /** Arms to measure. */
    arms: readonly ITtscBenchmarkAgentSample.Arm[];

    /** Samples of each arm. */
    runs: number;

    /** Attempts that follow a failed one. */
    retries: number;

    /** Attempts that may run at once. */
    concurrency: number;

    /** Question without the line of an arm. */
    question: string;

    /** Origin of the question, which every sample carries. */
    provenance: Pick<ITtscBenchmarkAgentSample, "promptId" | "questionSha256">;

    /** Lets the agent answer once. */
    answer(attempt: IAttempt): Promise<ITtscBenchmarkAgentSample>;

    /** Tells the operator one line. */
    say(line: string): void;
  }

  /**
   * Collects the samples of every arm.
   *
   * A failed attempt is repeated. The last attempt counts whatever it was, so
   * the report shows a run that never succeeded.
   */
  export async function measure(props: IProps): Promise<Samples> {
    const samples: Samples = { baseline: [], graph: [] };
    let spent = 0;
    const cells = props.arms.flatMap((arm) =>
      Array.from({ length: props.runs }, (_, index) => ({
        arm,
        run: index + 1,
      })),
    );
    let next = 0;
    // The lanes share one cursor, so a slow run never blocks a free lane.
    const lane = async (): Promise<void> => {
      while (next < cells.length) {
        const { arm, run } = cells[next++]!;
        const sample = await measureRun(props, arm, run);
        samples[arm].push(sample);
        spent += sample.cost ?? 0;
        props.say(
          `${title(arm, run)} ${describe(sample)}${sample.cost === undefined ? "" : `  [running $${spent.toFixed(2)}]`}`,
        );
      }
    };
    await Promise.all(
      Array.from(
        { length: Math.max(1, Math.min(props.concurrency, cells.length)) },
        lane,
      ),
    );
    return samples;
  }

  /**
   * Compares the medians of the arms, one line for each metric.
   *
   * @param arms Arms that were measured.
   */
  export function compare(
    arms: readonly ITtscBenchmarkAgentSample.Arm[],
    samples: Samples,
  ): string[] {
    const seconds = (value: number) => `${(value / 1000).toFixed(0)}s`;
    const priced: boolean = Object.values(samples).some((arm) =>
      arm.some((sample) => sample.cost !== undefined),
    );
    const metrics: ReadonlyArray<
      readonly [
        label: string,
        metric: ITtscBenchmarkAgentSample.Metric,
        format: (value: number) => string,
      ]
    > = [
      ["tokens", "tokens", String],
      ["tool calls", "tools", String],
      ...(priced
        ? ([
            ["cost", "cost", (value: number) => `$${value.toFixed(3)}`],
          ] as const)
        : []),
      ["wall time", "durMs", seconds],
    ];
    return metrics.map(([label, metric, format]) => {
      const medians: number[] = arms.map((arm) =>
        TtscBenchmarkGraphAgentSample.median(samples[arm], metric),
      );
      const [first = 0, second] = medians;
      const saved: string =
        second === undefined
          ? ""
          : ` (${first === 0 ? 0 : Math.round((1 - second / first) * 100)}%)`;
      return `  ${label.padEnd(12)} ${arms
        .map((arm, index) => `${arm} ${format(medians[index]!)}`)
        .join("  ->  ")}${saved}`;
    });
  }

  async function measureRun(
    props: IProps,
    arm: ITtscBenchmarkAgentSample.Arm,
    run: number,
  ): Promise<ITtscBenchmarkAgentSample> {
    const prompt: string = promptOf(props.question, arm);
    for (let attempts = 1; ; attempts++) {
      const sample = judge(await props.answer({ arm, run, prompt }), arm);
      if (
        TtscBenchmarkGraphAgentSample.isMeasured(sample) ||
        attempts > props.retries
      )
        return { ...sample, ...props.provenance, run, attempts };
      props.say(
        `${title(arm, run)} [FAILED]${sample.error ? ` ${sample.error}` : ""} retrying (${attempts}/${props.retries})`,
      );
    }
  }

  /**
   * Adds the line of an arm to the question.
   *
   * Without its line the baseline arm answers from its memory of a famous
   * project, opens no file and spends nothing. That is a recital, no baseline.
   *
   * A model that never opens its list of tools cannot be judged on them. Asked
   * to tour NestJS without a line, gpt-5.6 spent eleven shell commands and 502k
   * tokens and never named the server. With the line it called the graph twice
   * and spent 75k. The line names no tool, and every tool gets the same one.
   */
  function promptOf(
    question: string,
    arm: ITtscBenchmarkAgentSample.Arm,
  ): string {
    return `${question}\n\n${
      arm === "baseline"
        ? TtscBenchmarkGraph.GROUNDING
        : TtscBenchmarkGraph.TOOL_NUDGE
    }`;
  }

  /**
   * Fails a sample of the graph arm that never called its tool.
   *
   * The model declined to open its list of tools, or the server was not ready
   * when the session began. Either way the run measures a model that did not
   * look, and does not belong beside the runs that did. A run that failed before
   * keeps its own reason.
   */
  function judge(
    sample: ITtscBenchmarkAgentSample,
    arm: ITtscBenchmarkAgentSample.Arm,
  ): ITtscBenchmarkAgentSample {
    return arm === "baseline" || sample.graph > 0 || !sample.ok
      ? sample
      : {
          ...sample,
          ok: false,
          error:
            "graph arm never called the MCP; the model answered from the shell",
        };
  }

  function describe(sample: ITtscBenchmarkAgentSample): string {
    const calls: string = (
      [
        ["read", sample.reads],
        ["grep", sample.grep],
        ["shell", sample.shell],
        ["source", sample.sourceTouches ?? 0],
        ["graph", sample.graph],
        ["web", sample.web],
      ] as const
    )
      .filter(([, count]) => count !== undefined)
      .map(([name, count]) => `${name} ${count}`)
      .join(", ");
    return (
      (sample.cost === undefined ? "" : `$${sample.cost.toFixed(3)}, `) +
      `${sample.tokens} tok` +
      (sample.reasoning ? ` (${sample.reasoning} of them reasoning)` : "") +
      `, ${sample.tools} tools (${calls}), ${(sample.durMs / 1000).toFixed(0)}s` +
      (sample.ok
        ? ""
        : `  [FAILED${sample.error ? `: ${sample.error}` : ""}]`)
    );
  }

  function title(arm: ITtscBenchmarkAgentSample.Arm, run: number): string {
    return `  ${arm.padEnd(8)} run ${run}:`;
  }
}
