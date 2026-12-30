import fs from "node:fs";
import path from "node:path";

import { TtscBenchmarkConstant } from "./TtscBenchmarkConstant.ts";
import type { ITtscBenchmarkPerformanceRelease } from "./structures/ITtscBenchmarkPerformanceRelease.ts";

/** Collects the samples of one lane and writes their comparison. */
export class TtscBenchmarkPerformanceReleaseReport {
  private readonly measures: Map<
    string,
    ITtscBenchmarkPerformanceRelease.IMeasure
  > = new Map();

  /** Adds one sample of a measure. */
  public record(
    name: string,
    unit: ITtscBenchmarkPerformanceRelease.Unit,
    variant: ITtscBenchmarkPerformanceRelease.Variant,
    value: number,
    writeSpan?: number,
  ): void {
    TtscBenchmarkPerformanceReleaseReport.validate(
      name,
      unit,
      value,
      writeSpan,
    );
    let measure: ITtscBenchmarkPerformanceRelease.IMeasure | undefined =
      this.measures.get(name);
    if (measure === undefined) {
      measure = { name, unit, samples: { release: [], candidate: [] } };
      this.measures.set(name, measure);
    }
    if (measure.unit !== unit)
      throw new Error(`Inconsistent samples for ${name}`);
    measure.samples[variant].push(value);
    if (writeSpan !== undefined) {
      measure.writeSpans ??= {};
      (measure.writeSpans[variant] ??= []).push(writeSpan);
    }
  }

  /** Check each measurement and its optional write duration in milliseconds. */
  private static validate(
    name: string,
    unit: ITtscBenchmarkPerformanceRelease.Unit,
    value: number,
    span?: number,
  ): void {
    if (!Number.isFinite(value) || value < 0)
      throw new Error(`Inconsistent samples for ${name}`);
    if (
      span !== undefined &&
      (unit !== "ms" || !Number.isFinite(span) || span < 0 || span > value)
    )
      throw new Error(`Inconsistent write spans for ${name}`);
  }

  /**
   * Prints the comparison, keeps its samples as JSON, and warns about each
   * measure that became worse. It fails no job: the machine is shared, and a
   * reader judges the spread.
   */
  public write(
    header: Omit<ITtscBenchmarkPerformanceRelease, "measures">,
  ): void {
    const report: ITtscBenchmarkPerformanceRelease = {
      ...header,
      measures: [...this.measures.values()],
    };
    fs.mkdirSync(TtscBenchmarkConstant.WORK_ROOT, { recursive: true });
    fs.writeFileSync(
      path.join(
        TtscBenchmarkConstant.WORK_ROOT,
        `release-${report.lane}-${report.platform}.json`,
      ),
      `${JSON.stringify(report, null, 2)}\n`,
    );
    if (report.variant === undefined)
      TtscBenchmarkPerformanceReleaseReport.publish(report);
  }

  /**
   * Compare reports that two runs of one version each left below
   * `.work/results`. They may come from two machines.
   */
  public static compare(): void {
    for (const lane of ["watch", "launch"] as const) {
      const read = (
        variant: ITtscBenchmarkPerformanceRelease.Variant,
      ): ITtscBenchmarkPerformanceRelease => {
        const file = path.join(
          TtscBenchmarkConstant.WORK_ROOT,
          "results",
          `benchmark-${variant}`,
          `release-${lane}-linux-x64.json`,
        );
        return JSON.parse(fs.readFileSync(file, "utf8"));
      };
      this.publish(this.join(read("release"), read("candidate")), true);
    }
  }

  /** Pair measurements by name, independently of their recording order. */
  public static join(
    before: ITtscBenchmarkPerformanceRelease,
    after: ITtscBenchmarkPerformanceRelease,
  ): ITtscBenchmarkPerformanceRelease {
    if (
      before.variant !== "release" ||
      after.variant !== "candidate" ||
      !before.candidate ||
      before.candidate !== after.candidate ||
      before.release !== after.release ||
      before.lane !== after.lane ||
      before.platform !== after.platform ||
      before.processors !== after.processors
    )
      throw new Error("Incompatible benchmark reports");
    type Row = ITtscBenchmarkPerformanceRelease.IMeasure;
    const rows = new Map<string, Row>();
    for (const { variant, measures } of [before, after]) {
      if (variant === undefined) throw new Error("Missing benchmark variant");
      for (const { name, unit, samples, writeSpans } of measures) {
        const row: Row = rows.get(name) ?? {
          name,
          unit,
          samples: { release: [], candidate: [] },
        };
        if (
          unit !== row.unit ||
          row.samples[variant].length ||
          !Array.isArray(samples[variant]) ||
          !samples[variant].length
        )
          throw new Error(`Inconsistent samples for ${name}`);
        row.samples[variant] = samples[variant];
        const spans = writeSpans?.[variant];
        if (spans !== undefined) {
          if (!Array.isArray(spans) || spans.length !== samples[variant].length)
            throw new Error(`Inconsistent write spans for ${name}`);
          row.writeSpans ??= {};
          row.writeSpans[variant] = spans;
        }
        for (const [i, value] of samples[variant].entries())
          this.validate(name, unit, value, spans?.[i]);
        rows.set(name, row);
      }
    }
    const editPeaks = [...(before.editPeaks ?? []), ...(after.editPeaks ?? [])];
    return {
      ...before,
      variant: undefined,
      cpuModels: {
        release: before.cpuModels?.release,
        candidate: after.cpuModels?.candidate,
      },
      measures: [...rows.values()],
      ...(editPeaks.length ? { editPeaks } : {}),
    };
  }

  /** Send the completed comparison to the console and the job summary. */
  private static publish(
    report: ITtscBenchmarkPerformanceRelease,
    separate: boolean = false,
  ): void {
    const text =
      (separate ? "Versions ran on separate Linux runners.\n\n" : "") +
      this.render(report);
    process.stdout.write(text);
    if (process.env.GITHUB_STEP_SUMMARY !== undefined)
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
    if (process.env.GITHUB_ACTIONS === "true")
      for (const measure of report.measures)
        if (
          this.verdict(measure) === "worse" &&
          this.comparable(report, measure)
        )
          process.stdout.write(
            `::warning title=Worse than ttsc ${report.release}::` +
              `${report.platform} ${measure.name}\n`,
          );
  }

  /** Renders the comparison as a Markdown table. */
  public static render(report: ITtscBenchmarkPerformanceRelease): string {
    const cell = (
      measure: ITtscBenchmarkPerformanceRelease.IMeasure,
      variant: ITtscBenchmarkPerformanceRelease.Variant,
    ): string => {
      const values: number[] = measure.samples[variant];
      if (values.length === 0) return "none";
      const { low, median, high } = this.spread(values);
      const spans = measure.writeSpans?.[variant];
      const writes = spans
        ? ` (writes ${this.spread(spans).median.toFixed(1)} ms)`
        : "";
      return `${median.toFixed(1)} [${low.toFixed(1)}, ${high.toFixed(1)}] n=${values.length}${writes}`;
    };
    return [
      `### ${report.lane}, ${report.platform}, ${report.processors} processors`,
      "",
      `CPU models (release ${report.cpuModels?.release ?? "unknown"}, candidate ${report.cpuModels?.candidate ?? "unknown"}).`,
      "",
      "Median [first quartile, third quartile] and the number of samples.",
      "",
      `| Measure | Unit | ttsc ${report.release} | ${report.candidate.slice(0, 9)} | Verdict |`,
      "| --- | --- | --- | --- | --- |",
      ...report.measures.map(
        (measure) =>
          `| ${measure.name} | ${measure.unit} | ${cell(measure, "release")} | ` +
          `${cell(measure, "candidate")} | ${this.verdict(measure)}` +
          `${this.comparable(report, measure) ? "" : " (other CPU)"} |`,
      ),
      ...(report.editPeaks ?? []).map(
        (peak) =>
          `\n${peak.variant} ${peak.kind} edit peak during ${peak.phase} — ` +
          `${peak.total.toFixed(1)} MiB total, ` +
          `${peak.launcher.toFixed(1)} MiB launcher, ` +
          `${peak.descendants.toFixed(1)} MiB descendants.\n` +
          (peak.processes ?? [])
            .map((row) => {
              const prior =
                row.before === undefined
                  ? "absent before edits"
                  : `before edits ${row.before.toFixed(1)} MiB`;
              return `\n- ${row.command} ${row.resident.toFixed(1)} MiB (${prior})\n`;
            })
            .join(""),
      ),
      "",
      "",
    ].join("\n");
  }

  /**
   * Whether the verdict of a measure speaks about the versions. The time of two
   * CPU models speaks about the runners just as much.
   */
  public static comparable(
    report: Pick<ITtscBenchmarkPerformanceRelease, "cpuModels">,
    measure: Pick<ITtscBenchmarkPerformanceRelease.IMeasure, "unit">,
  ): boolean {
    const { release, candidate } = report.cpuModels ?? {};
    return (
      measure.unit !== "ms" ||
      release === undefined ||
      candidate === undefined ||
      release === candidate
    );
  }

  /**
   * Compares the middle halves of both sample lists. They must lie apart before
   * one variant counts as better.
   */
  public static verdict(
    measure: ITtscBenchmarkPerformanceRelease.IMeasure,
  ): ITtscBenchmarkPerformanceRelease.Verdict | "incomplete" {
    const { release, candidate } = measure.samples;
    if (release.length === 0 || candidate.length === 0) return "incomplete";
    const before: ITtscBenchmarkPerformanceRelease.ISpread =
      this.spread(release);
    const after: ITtscBenchmarkPerformanceRelease.ISpread =
      this.spread(candidate);
    if (after.low > before.high) return "worse";
    return after.high < before.low ? "better" : "equal";
  }

  /** Returns the quartiles of a list that is not empty, interpolated linearly. */
  public static spread(
    values: readonly number[],
  ): ITtscBenchmarkPerformanceRelease.ISpread {
    const sorted: number[] = [...values].sort((x, y) => x - y);
    const at = (share: number): number => {
      const position: number = (sorted.length - 1) * share;
      const below: number = sorted[Math.floor(position)]!;
      const above: number = sorted[Math.ceil(position)]!;
      return below + (above - below) * (position - Math.floor(position));
    };
    return { low: at(0.25), median: at(0.5), high: at(0.75) };
  }
}
