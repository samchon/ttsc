import assert from "node:assert/strict";

import { judgeUnitCoverage } from "../../../../../config/judgeUnitCoverage";

/**
 * Verifies the coverage gate fails when a package gains one statement without a
 * unit test, because a share of the whole hides it behind tested code.
 *
 * 1. Judge packages below, at and above their limit.
 * 2. Require a failure for a package without a limit and a limit without a
 *    package.
 * 3. Require the places without a run for each package that failed, and for no
 *    other.
 *
 * @evidence contracts/testing.md#behavioral-verification The judge that both unit runners fail by is called with a measurement, and its whole answer is compared.
 * @evidence contracts/testing.md#independent-expectations The report and the failures are literals, and the numbers are added by hand.
 * @evidence contracts/testing.md#distinguishing-cases One statement separates the package at its limit from the one above. A new package and a removed one differ from both. Two places share one line.
 * @evidence contracts/testing.md#execution-ownership An in-process unit over authored numbers.
 */
export function test_unit_coverage_holds_every_package_to_its_limit(): void {
  const missed = (...places: [file: string, line: number, count: number][]) =>
    places.map(([file, line, statements]) => ({ file, line, statements }));
  assert.deepEqual(
    judgeUnitCoverage(
      {
        fresh: { statements: 10, missed: missed(["f.go", 4, 2]) },
        above: {
          statements: 100,
          missed: missed(
            ["a.ts", 3, 1],
            ["a.ts", 3, 1],
            ["a.ts", 9, 1],
            ["b.ts", 1, 1],
          ),
        },
        at: { statements: 50, missed: missed(["c.ts", 1, 3]) },
        below: { statements: 40, missed: [] },
      },
      { above: 3, at: 3, below: 2, gone: 5 },
    ),
    {
      report: [
        "Statements without a unit test: missed / all, limit",
        "  above: 4 / 100, 3",
        "    a.ts: 3 9",
        "    b.ts: 1",
        "  at: 3 / 50, 3",
        "  below: 0 / 40, 2",
        "    The limit can fall from 2 to 0.",
        "  fresh: 2 / 10, none",
        "    f.go: 4",
        "  Total: 9 / 200, 95.50 % ran",
      ],
      failures: [
        "above has 4 statements without a unit test, and its limit is 3",
        "fresh has no limit for its 2 statements without a unit test",
        "gone has a limit, but nothing of it was measured",
      ],
    },
  );
}
