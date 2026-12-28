import assert from "node:assert/strict";
import path from "node:path";

import { parseHostWitnesses } from "../../../../../packages/ttsc/src/compiler/internal/parseHostWitnesses";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies the witnesses a plugin host reports keep only what is certain.
 *
 * A witness lets a later build skip work. A malformed one must be named, and
 * two spellings of one path that disagree must prove nothing about it.
 *
 * 1. Decode absent, foreign and malformed reports.
 * 2. Decode one path in several spellings with equal and different witnesses.
 *
 * @evidence contracts/testing.md#behavioral-verification The production decoder answers each authored report.
 * @evidence contracts/testing.md#independent-expectations Each expected record follows from the authored paths, which join to one location.
 * @evidence contracts/testing.md#distinguishing-cases Agreement keeps a path and disagreement drops it for good. A malformed row leaves its neighbors, and a report of another shape leaves nothing.
 * @evidence contracts/testing.md#execution-ownership In-process calls that open no file.
 */
export function test_host_witnesses_of_one_path_must_agree(): void {
  const root = path.resolve("/work");
  const file = path.join(root, "a.json");
  const other = path.join(root, "b.json");
  const detour = (name: string) => [root, name, "..", "a.json"].join(path.sep);
  const first = "1".repeat(64);
  const second = "2".repeat(64);
  const ledger = new TestFailureLedger();

  assert.deepEqual(parseHostWitnesses(undefined, "hash"), {});
  assert.deepEqual(parseHostWitnesses({}, "hash"), {});
  for (const value of [null, [file], first, 1])
    ledger.row(`a report of ${JSON.stringify(value)}`, () =>
      assert.deepEqual(parseHostWitnesses(value, "hash"), { malformed: true }),
    );
  for (const [label, kind, bad] of [
    ["a relative file", "hash", { "a.json": first }],
    ["a short hash", "hash", { [file]: "1" }],
    ["a hash of another type", "hash", { [file]: 1 }],
    ["a relative target", "realpath", { [file]: "a.json" }],
  ] as const)
    ledger.row(label, () =>
      assert.deepEqual(parseHostWitnesses({ ...bad, [other]: null }, kind), {
        malformed: true,
        values: { [other]: null },
      }),
    );

  ledger.row("equal witnesses of two spellings", () =>
    assert.deepEqual(
      parseHostWitnesses({ [file]: first, [detour("x")]: first }, "hash"),
      { values: { [file]: first } },
    ),
  );
  ledger.row("equal targets of two spellings", () =>
    assert.deepEqual(
      parseHostWitnesses(
        { [file]: file, [detour("x")]: detour("y") },
        "realpath",
      ),
      { values: { [file]: file } },
    ),
  );
  ledger.row("a disagreement that a third spelling cannot settle", () =>
    assert.deepEqual(
      parseHostWitnesses(
        {
          [file]: first,
          [detour("x")]: second,
          [detour("y")]: second,
          [other]: null,
        },
        "hash",
      ),
      { conflicts: new Set([file]), values: { [other]: null } },
    ),
  );
  ledger.row("nothing but a disagreement", () =>
    assert.deepEqual(
      parseHostWitnesses({ [file]: first, [detour("x")]: null }, "hash"),
      { conflicts: new Set([file]) },
    ),
  );
  ledger.throwIfFailed("host witnesses");
}
