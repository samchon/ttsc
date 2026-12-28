import type { IUnitCoverage } from "./IUnitCoverage.ts";

/**
 * Compare the statements that no unit test ran with the most allowed.
 *
 * The limit is a number of statements and no share, because a share also rises
 * when tested code grows beside untested code. New code therefore needs a test
 * that runs it, and removed tests are noticed. A package without a limit fails,
 * and so does a limit without a package, so neither list can silently shrink.
 *
 * A failed test runs less than it does otherwise. Its run is therefore printed
 * with every place and compared with no limit, and the caller fails by the
 * test.
 *
 * @param measured What the run measured, by package.
 * @param limits The most statements without a run, by package. Undefined after
 *   a run with a failed test.
 * @returns The lines to print, and one line per broken limit. The places
 *   without a run are printed for each package whose limit is broken or absent,
 *   and for all packages when nothing is judged.
 */
export function judgeUnitCoverage(
  measured: Readonly<Record<string, IUnitCoverage>>,
  limits: Readonly<Record<string, number>> | undefined,
): { report: string[]; failures: string[] } {
  const report = [
    limits === undefined
      ? "Statements without a unit test in a failed run, not judged: missed / all"
      : "Statements without a unit test: missed / all, limit",
  ];
  const failures: string[] = [];
  let all = 0;
  let total = 0;
  for (const owner of Object.keys(measured).sort()) {
    const { statements, missed } = measured[owner]!;
    const count = missed.reduce((sum, place) => sum + place.statements, 0);
    all += statements;
    total += count;
    if (limits === undefined) {
      report.push(
        `  ${owner}: ${count} / ${statements}`,
        ...listPlaces(missed),
      );
      continue;
    }
    const limit = limits[owner];
    report.push(`  ${owner}: ${count} / ${statements}, ${limit ?? "none"}`);
    if (limit !== undefined && count <= limit) {
      if (count < limit)
        report.push(`    The limit can fall from ${limit} to ${count}.`);
      continue;
    }
    failures.push(
      limit === undefined
        ? `${owner} has no limit for its ${count} statements without a unit test`
        : `${owner} has ${count} statements without a unit test, and its limit is ${limit}`,
    );
    report.push(...listPlaces(missed));
  }
  const share = all === 0 ? 0 : (100 * (all - total)) / all;
  report.push(`  Total: ${total} / ${all}, ${share.toFixed(2)} % ran`);
  for (const owner of Object.keys(limits ?? {}).sort())
    if (measured[owner] === undefined)
      failures.push(`${owner} has a limit, but nothing of it was measured`);
  return { report, failures };
}

/** One line per file with the lines of its places. */
function listPlaces(missed: IUnitCoverage["missed"]): string[] {
  const files = new Map<string, Set<number>>();
  for (const { file, line } of missed) {
    const lines = files.get(file);
    if (lines === undefined) files.set(file, new Set([line]));
    else lines.add(line);
  }
  return [...files].map(
    ([file, lines]) => `    ${file}: ${[...lines].join(" ")}`,
  );
}
