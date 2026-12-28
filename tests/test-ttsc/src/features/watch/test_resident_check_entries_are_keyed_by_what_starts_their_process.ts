import assert from "node:assert/strict";

import { planResidentCheckEntries } from "../../../../../packages/ttsc/src/compiler/internal/build/planResidentCheckEntries";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies a planned check names the resident process it needs by everything
 * that process is started with.
 *
 * A resident process holds the options it was started with. A key that missed
 * one of them would hand a check to a process with other options, and the check
 * would answer from a wrong Program.
 *
 * 1. Plan nothing, and one resident check.
 * 2. Change the binary, the name, the arguments, the forwarded compiler payload
 *    and the directory it is read from, each alone: the key changes.
 * 3. Plan a transform, a check without a resident process and one with it: the
 *    transform has no place, and the second one no key.
 *
 * @evidence contracts/testing.md#behavioral-verification The production planner selects the entries and builds each key.
 * @evidence contracts/testing.md#independent-expectations What starts a process is listed here by hand; keys are only compared with each other, never spelled.
 * @evidence contracts/testing.md#distinguishing-cases Every startup input changes alone against an equal plan. A payload is compared with a longer one that begins alike.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a synthetic plugin description; no process, binary or file is involved.
 */
export const test_resident_check_entries_are_keyed_by_what_starts_their_process =
  (): void => {
    const plugin = {
      binary: "/virtual/plugin",
      capabilities: { residentCheck: true },
      config: { transform: "@ttsc/lint" },
      kind: "executable",
      name: "@ttsc/lint",
      source: "/virtual/plugin-source",
      stage: "check",
    } as const;
    const args = ["check", "--cwd=/virtual"];
    const key = (
      candidate: Parameters<typeof planResidentCheckEntries>[0][number],
      argv: readonly string[] = args,
      ...compiler: [payload?: string, cwd?: string]
    ): string | undefined => {
      const plans = planResidentCheckEntries(
        [candidate],
        () => [...argv],
        ...compiler,
      );
      assert.equal(plans.length, 1);
      assert.equal(plans[0]!.entryIndex, 0);
      return plans[0]!.key;
    };

    const ledger = new TestFailureLedger();
    ledger.row("nothing is configured", () =>
      assert.deepEqual(
        planResidentCheckEntries([], () => []),
        [],
      ),
    );
    ledger.row("an equal start", () => {
      assert.notEqual(key(plugin), undefined);
      assert.equal(key({ ...plugin }), key(plugin));
      assert.equal(
        key(plugin, args, '["--strict"]', "A"),
        key(plugin, args, '["--strict"]', "A"),
      );
    });
    for (const [name, left, right] of [
      [
        "another binary",
        () => key({ ...plugin, binary: "/virtual/other-plugin" }),
        () => key(plugin),
      ],
      [
        "another name",
        () => key({ ...plugin, name: "other-plugin" }),
        () => key(plugin),
      ],
      [
        "another argument",
        () => key(plugin, [...args, "--fix"]),
        () => key(plugin),
      ],
      [
        "another compiler payload",
        () => key(plugin, args, '["--strict"]'),
        () => key(plugin, args, '["--strict","false"]'),
      ],
      [
        "another directory of the compiler arguments",
        () => key(plugin, args, '["@flags.rsp"]', "A"),
        () => key(plugin, args, '["@flags.rsp"]', "B"),
      ],
    ] as const)
      ledger.row(name, () => assert.notEqual(left(), right()));
    ledger.row("a transform and a check without a resident process", () => {
      const nonresident = { ...plugin, capabilities: { residentCheck: false } };
      const selected = planResidentCheckEntries(
        [{ ...plugin, stage: "transform" }, nonresident, plugin],
        () => [...args],
      );
      assert.deepEqual(
        selected.map((entry) => entry.entryIndex),
        [0, 1],
      );
      assert.equal(selected[0]!.plugin, nonresident);
      assert.equal(selected[1]!.plugin, plugin);
      assert.deepEqual(selected[0]!.args, args);
      assert.equal(selected[0]!.key, undefined);
      assert.equal(selected[1]!.key, key(plugin));
    });
    ledger.throwIfFailed("the plan of resident check entries failed");
  };
