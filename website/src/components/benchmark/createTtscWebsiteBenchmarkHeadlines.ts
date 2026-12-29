import type { ITtscWebsiteBenchmark } from "../../structures/ITtscWebsiteBenchmark";
import TtscWebsiteBenchmarkFormat from "./TtscWebsiteBenchmarkFormat";

const {
  findLegacyEslint,
  findMeasured,
  findMeasurement,
  formatFlag,
  lintPluginMs,
  measurementMs,
} = TtscWebsiteBenchmarkFormat;

type Headline = ITtscWebsiteBenchmark.Headline;
type Measurement = ITtscWebsiteBenchmark.Measurement;
type Threading = ITtscWebsiteBenchmark.Threading;

const THREADINGS: readonly Threading[] = [
  "single",
  "checkers2",
  "checkers4",
  "checkers8",
  "multi",
];

/**
 * Compares each operation of a project with the tool that ttsc replaces.
 *
 * The fastest threading is found by its time, because more checkers are not
 * always faster. An operation without both sides is left out.
 *
 * The lint row takes the pass of `@ttsc/lint` alone, as `--diagnostics` reports
 * it beside a check, which is also what the dashboard shows.
 *
 * @param project A project of the performance report.
 */
export default function createTtscWebsiteBenchmarkHeadlines(
  project: ITtscWebsiteBenchmark.Project,
): Headline[] {
  const cells = project.measurements;
  const tsc = (op: "build" | "noEmit") =>
    findMeasured(cells, {
      branch: "legacy",
      tool: "tsc",
      op,
      threading: "multi",
    });
  const ttsc = (op: "build" | "noEmit") =>
    fastest(cells, { branch: "ttsc", tool: "ttsc", op }, measurementMs);

  const headlines: Headline[] = [];
  const push = (
    op: string,
    baselineLabel: string,
    fastLabel: string,
    baseline: Measurement | undefined,
    fast: Fastest | undefined,
    note: (flag: string) => string,
  ): void => {
    if (!baseline || !fast) return;
    const baselineMs = measurementMs(baseline);
    headlines.push({
      op,
      baselineLabel,
      fastLabel,
      baselineMs,
      fastMs: fast.ms,
      factor: baselineMs / fast.ms,
      note: note(formatFlag(fast.threading)).replace(/ +/g, " "),
    });
  };
  push(
    "Build",
    "tsc",
    "ttsc",
    tsc("build"),
    ttsc("build"),
    (flag) => `ttsc ${flag} vs tsc`,
  );
  push(
    "Type-check",
    "tsc --noEmit",
    "ttsc --noEmit",
    tsc("noEmit"),
    ttsc("noEmit"),
    (flag) => `ttsc ${flag} vs tsc`,
  );
  push(
    "Lint",
    "eslint",
    "@ttsc/lint",
    findLegacyEslint(cells),
    fastest(
      cells,
      { branch: "ttsc-lint", tool: "ttsc+@ttsc/lint", op: "noEmit" },
      lintPluginMs,
    ),
    () => "@ttsc/lint pass vs eslint",
  );
  push(
    "Format",
    "prettier",
    "ttsc format",
    findMeasured(cells, {
      branch: "legacy",
      tool: "prettier",
      op: "format",
      threading: "multi",
    }),
    // The tool of these cells, `ttsc-format`, is outside the typed names.
    fastest(cells, { branch: "ttsc-lint", op: "format" }, measurementMs),
    (flag) => `ttsc format ${flag} vs prettier`,
  );
  return headlines;
}

interface Fastest {
  ms: number;
  threading: Threading;
}

function fastest(
  cells: Measurement[],
  options: ITtscWebsiteBenchmark.MeasurementOptions,
  timeOf: (cell: Measurement) => number,
): Fastest | undefined {
  let best: Fastest | undefined;
  for (const threading of THREADINGS) {
    const cell = findMeasurement(cells, { ...options, threading });
    const ms = cell === undefined ? 0 : timeOf(cell);
    if (ms > 0 && (best === undefined || ms < best.ms))
      best = { ms, threading };
  }
  return best;
}
