import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Verifies the Go units name every skipped test with its reason and fail on a
 * skip the plan does not hold.
 *
 * Go counts a skipped test as passed, so without this a green run hides what
 * did not run.
 *
 * 1. Report a planned skip, one without a word and two unplanned ones, one of them
 *    a subtest whose parent passed.
 * 2. Let a planned skip run, and repeat the same events on a system without plan.
 * 3. Keep the console as plain `go test` writes it: a failed test's output, that
 *    of a test that never ended, and lines that are no events.
 *
 * @evidence contracts/testing.md#behavioral-verification The report that `config/test-go.mjs` prints and fails by reads event lines in the form of `go test -json`.
 * @evidence contracts/testing.md#independent-expectations The events, the whole console text and the verdicts are literals.
 * @evidence contracts/testing.md#distinguishing-cases Planned and unplanned, top-level and nested, with and without a reason, a planned skip that ran or failed, two systems, and two packages in two streams.
 * @evidence contracts/testing.md#execution-ownership An in-process unit over authored lines; no Go command runs.
 */
export async function test_go_report_requires_a_plan_for_every_skip(): Promise<void> {
  const { createGoTestReport } = (await import(
    pathToFileURL(
      path.join(TestProject.WORKSPACE_ROOT, "config/go-test-report.mjs"),
    ).href
  )) as {
    createGoTestReport: (options: {
      platform: NodeJS.Platform;
      print: (text: string) => void;
      skips: Record<string, readonly NodeJS.Platform[]>;
    }) => {
      finish: () => string[];
      open: () => { end: () => void; line: (line: string) => void };
    };
  };
  const report = (
    platform: NodeJS.Platform,
    streams: (object | string)[][],
  ) => {
    let printed = "";
    const { finish, open } = createGoTestReport({
      platform,
      print: (text) => void (printed += text),
      skips: { TestPlanned: ["linux"], TestSilent: ["linux"] },
    });
    for (const events of streams) {
      const stream = open();
      for (const event of events)
        stream.line(typeof event === "string" ? event : JSON.stringify(event));
      stream.end();
    }
    return { failures: finish(), printed };
  };
  /** The events of one test: its output, then how it ended. */
  const ended = (
    Test: string,
    Action: "fail" | "pass" | "skip",
    said: string[] = [],
    Package = "one",
  ): object[] => [
    { Action: "run", Package, Test },
    ...[
      `=== RUN   ${Test}\n`,
      ...said,
      `--- ${Action.toUpperCase()}: ${Test}\n`,
    ].map((Output) => ({ Action: "output", Output, Package, Test })),
    { Action, Elapsed: 0.5, Package, Test },
  ];

  const events = [
    [
      ...ended("TestPlanned", "skip", ["    a_test.go:9: no junction\n"]),
      ...ended("TestSilent", "skip"),
      ...ended("TestParent/child", "skip", [
        "    b_test.go:7: refused:\n",
        "        why\n",
      ]),
      ...ended("TestParent", "pass", ["    b_test.go:5: unseen\n"]),
      { Action: "output", Output: "ok  \tone\t0.1s\n", Package: "one" },
      { Action: "pass", Elapsed: 1, Package: "one" },
    ],
    ended("TestOther", "skip", ["    c_test.go:1: not here\n"], "two"),
  ];
  const skipped = [
    "ok  \tone\t0.1s",
    "Skipped Go tests",
    "  one TestPlanned: a_test.go:9: no junction",
    "  one TestSilent: no reason given",
    "  one TestParent/child: b_test.go:7: refused: why",
    "  two TestOther: c_test.go:1: not here",
    "Slowest Go tests",
    "  0.50s one TestPlanned",
    "  0.50s one TestSilent",
    "  0.50s one TestParent",
    "  0.50s two TestOther",
    "",
  ].join("\n");
  const unplanned = (platform: string, ...names: string[]): string[] =>
    names.map((name) => `${name} skipped on ${platform}, where it must run`);
  assert.deepEqual(report("linux", events), {
    failures: unplanned("linux", "TestParent/child", "TestOther"),
    printed: skipped,
  });
  assert.deepEqual(report("win32", events), {
    failures: unplanned(
      "win32",
      "TestPlanned",
      "TestSilent",
      "TestParent/child",
      "TestOther",
    ),
    printed: skipped,
  });

  // A planned skip that ran is a stale plan; one that failed has failed already.
  const ran = [
    [...ended("TestPlanned", "pass"), ...ended("TestSilent", "fail")],
  ];
  assert.deepEqual(report("linux", ran).failures, [
    "TestPlanned ran on linux, where unitPopulation expects it to skip",
  ]);
  assert.deepEqual(report("darwin", ran).failures, []);

  const { failures, printed } = report("linux", [
    [
      "# one",
      ...ended("TestBroken", "fail", ["    d_test.go:3: wrong\n"]),
      { Action: "output", Output: "panic\n", Package: "one", Test: "TestDied" },
      { Action: "output", Output: "FAIL\tone\n", Package: "one" },
      { Action: "output", Output: "cut\n", Package: "one", Test: "TestCut" },
    ],
  ]);
  assert.deepEqual(failures, []);
  assert.equal(
    printed,
    [
      "# one",
      "=== RUN   TestBroken",
      "    d_test.go:3: wrong",
      "--- FAIL: TestBroken",
      "panic",
      "FAIL\tone",
      "cut",
      "Slowest Go tests",
      "  0.50s one TestBroken",
      "",
    ].join("\n"),
  );
}
