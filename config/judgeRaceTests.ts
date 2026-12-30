/**
 * Judge what each entry of the race lane proved in one run of `go test -json`.
 *
 * Packages share a command, so its exit status says nothing about one of them.
 * An entry therefore fails with its own package, also after a build error, a
 * panic or a race outside every test. A command that failed while every package
 * passed has a failure of its own. Every passed or skipped test and subtest is
 * also judged for skip compliance, so an unplanned skip cannot pass silently
 * beside sibling passing tests.
 *
 * @param entries What the command had to run.
 * @param status Its exit code, or `null` after a signal.
 * @param stdout Its whole event stream.
 * @param judgeSkip Optional skip judge (e.g. `judgeUnitSkip` over
 *   `unitPopulation.skips`); without one, any `skip` event fails.
 * @returns The passed top-level tests of each entry that held, one line for
 *   each that did not, and the output of the tests as Go printed it.
 */
export function judgeRaceTests(
  entries: readonly IEntry[],
  status: number | null,
  stdout: string,
  judgeSkip?: (name: string, skipped: boolean) => string | undefined,
): {
  passed: { entry: string; tests: number }[];
  failures: string[];
  output: string;
} {
  const output: string[] = [];
  const results: IResult[] = [];
  const failures: string[] = [];
  for (const line of stdout.split("\n")) {
    if (!line.startsWith("{")) {
      if (line) output.push(`${line}\n`);
      continue;
    }
    const event = JSON.parse(line) as IEvent;
    if (event.Output) output.push(event.Output);
    if (
      event.Test !== undefined &&
      (event.Action === "pass" || event.Action === "skip")
    ) {
      const skipped = event.Action === "skip";
      const unplanned = judgeSkip
        ? judgeSkip(event.Test, skipped)
        : skipped
          ? `${event.Test}: skipped`
          : undefined;
      if (unplanned !== undefined) failures.push(unplanned);
    }
    // The result of a subtest is also its parent's.
    if (event.Test?.includes("/")) continue;
    if (event.Action === "pass" || event.Action === "fail") results.push(event);
  }

  const passed: { entry: string; tests: number }[] = [];
  for (const { entry, population, pattern } of entries) {
    const folder = population.replace(/^\.|\/$/g, "");
    const own = results.filter(({ Package }) => Package.endsWith(folder));
    const tests = own.filter(
      ({ Action, Test }) =>
        Action === "pass" &&
        Test !== undefined &&
        (!pattern || new RegExp(pattern).test(Test)),
    ).length;
    if (own.some(({ Action }) => Action === "fail"))
      failures.push(`${entry}: failed`);
    else if (tests === 0) failures.push(`${entry}: no test passed`);
    else passed.push({ entry, tests });
  }
  if (status !== 0 && !results.some(({ Action }) => Action === "fail"))
    failures.push(
      `go test -race ended with ${status} and names no failed package`,
    );
  return { passed, failures, output: output.join("") };
}

/** A package of the lane, or the tests of it that the pattern names. */
interface IEntry {
  /** The entry as the lane spells it. */
  entry: string;
  /** Folder of the package in the checkout, such as `./packages/ttsc/driver`. */
  population: string;
  /** Regular expression of the test names; every test without one. */
  pattern?: string;
}

/** One line of `go test -json`; `Test` is absent for the package itself. */
interface IEvent {
  Action: string;
  Package: string;
  Test?: string;
  Output?: string;
}

type IResult = Pick<IEvent, "Action" | "Package" | "Test">;
