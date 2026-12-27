import assert from "node:assert/strict";

import { judgeRaceTests } from "../../../../../config/judgeRaceTests";

/**
 * Verifies the race lane fails an entry with its own package alone, because
 * packages that share a Go command also share its exit status.
 *
 * 1. Fail one test of one package beside a package that passes.
 * 2. Fail a package by a build error, and by a race that no test owns.
 * 3. Fail the command while every package passed, and let one pattern of a passing
 *    package match no test.
 *
 * @evidence contracts/testing.md#behavioral-verification The judge of `config/test-go-race.mjs` reads event lines in the form of `go test -json` and its verdicts are compared.
 * @evidence contracts/testing.md#independent-expectations The events follow the documentation of test2json, and every verdict is a literal.
 * @evidence contracts/testing.md#distinguishing-cases A failed package beside a passing one, folders where one name ends another, a failure without any failed test, a failure without any package, a renamed test, a subtest and a line that is no event.
 * @evidence contracts/testing.md#execution-ownership An in-process unit over authored lines; no Go command runs.
 */
export function test_race_lane_judges_each_entry_by_its_own_package(): void {
  const whole = (population: string) => ({ entry: population, population });
  const event = (
    Action: string,
    folder: string,
    Test?: string,
    Output?: string,
  ): string =>
    JSON.stringify({
      Action,
      Package: `github.com/samchon/ttsc/packages/${folder}`,
      Test,
      Output,
    });

  assert.deepEqual(
    judgeRaceTests(
      [whole("./packages/ttsc/driver"), whole("./packages/ttsc/test/driver")],
      1,
      [
        "go: downloading a module",
        event("run", "ttsc/driver", "TestBroken"),
        event("output", "ttsc/driver", "TestBroken", "wrong\n"),
        event("pass", "ttsc/driver", "TestWhole"),
        event("fail", "ttsc/driver", "TestBroken"),
        event("fail", "ttsc/driver"),
        event("pass", "ttsc/test/driver", "TestOther/row"),
        event("pass", "ttsc/test/driver", "TestOther"),
        event("pass", "ttsc/test/driver"),
        "",
      ].join("\n"),
    ),
    {
      passed: [{ entry: "./packages/ttsc/test/driver", tests: 1 }],
      failures: ["./packages/ttsc/driver: failed"],
      output: "go: downloading a module\nwrong\n",
    },
  );

  // Go names the package of a build that failed and runs none of its tests.
  const packageOnly = (status: number, ...lines: string[]) =>
    judgeRaceTests([whole("./packages/lint/rule")], status, lines.join("\n"));
  for (const lines of [
    [event("fail", "lint/rule")],
    [event("pass", "lint/rule", "TestWhole"), event("fail", "lint/rule")],
  ])
    assert.deepEqual(packageOnly(1, ...lines), {
      passed: [],
      failures: ["./packages/lint/rule: failed"],
      output: "",
    });

  const passing = [
    event("pass", "lint/rule", "TestWhole"),
    event("pass", "lint/rule"),
  ];
  assert.deepEqual(packageOnly(2, ...passing).failures, [
    "go test -race ended with 2 and names no failed package",
  ]);
  const population = "./packages/lint/rule";
  assert.deepEqual(
    judgeRaceTests(
      ["^TestWhole$", "^TestRenamed$"].map((pattern) => ({
        entry: `${population}=${pattern}`,
        population,
        pattern,
      })),
      0,
      passing.join("\n"),
    ),
    {
      passed: [{ entry: `${population}=^TestWhole$`, tests: 1 }],
      failures: [`${population}=^TestRenamed$: no test passed`],
      output: "",
    },
  );
}
