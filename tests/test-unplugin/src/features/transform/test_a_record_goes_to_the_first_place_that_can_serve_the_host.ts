import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TtscProjectRecordUnwritableError } from "../../../../../packages/unplugin/src/core/transform/errors/TtscProjectRecordUnwritableError";
import { notifyProjectRecord } from "../../../../../packages/unplugin/src/core/transform/watch/notifyProjectRecord";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { refusesWrites } from "../../internal/refusesWrites";
import { createCachedDeliveryUnitFixture } from "../../internal/transform-project-cache/createCachedDeliveryUnitFixture";

/**
 * Verifies which of its two places holds the record of a project, for every
 * state of both.
 *
 * A record that cannot move leaves stale modules in a watching host, and a
 * module without a record depends on its own bytes alone. So the first place
 * that serves the host has to be found, and a watching host refuses to go on
 * without one.
 *
 * 1. Put each of the two places into each state: nothing there, a record that can
 *    be written, one that cannot, and a place that takes no file at all.
 * 2. Deliver an equal generation to a watching host, to one whose compile failed,
 *    and to a host that builds once.
 * 3. Compare the place that each is handed with a written table.
 *
 * @evidence contracts/testing.md#behavioral-verification The real publication runs over real files, and the path that the host gets is compared.
 * @evidence contracts/testing.md#independent-expectations A watching host needs a record that can move. A failed compile keeps its own diagnostics, so any record that exists serves it. A host that builds once proves the record at its next start, so one with the right bytes serves it.
 * @evidence contracts/testing.md#distinguishing-cases All sixteen pairs of states and three hosts, so a place that is passed over is told from one that is taken for want of a better one.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a literal generation and a temporary project. A user whom no permission stops skips the pairs that need one.
 */
export function test_a_record_goes_to_the_first_place_that_can_serve_the_host(): void {
  type Answer = "first" | "second" | "none" | "refusal";
  const states = ["absent", "usable", "locked", "blocked"] as const;
  // The answers for a watching host, a failed compile there, and one build.
  const first: Answer[] = ["first", "first", "first"];
  const second: Answer[] = ["second", "second", "second"];
  const table: Record<string, Answer[]> = {
    "absent absent": first,
    "absent usable": first,
    "absent locked": first,
    "absent blocked": first,
    "usable absent": first,
    "usable usable": first,
    "usable locked": first,
    "usable blocked": first,
    "locked absent": second,
    "locked usable": second,
    "locked locked": ["refusal", "first", "second"],
    "locked blocked": ["refusal", "first", "first"],
    "blocked absent": second,
    "blocked usable": second,
    "blocked locked": ["refusal", "second", "second"],
    "blocked blocked": ["refusal", "none", "none"],
  };
  const hosts = [
    { failed: false, name: "a watching host", watching: true },
    { failed: true, name: "a failed compile", watching: true },
    { failed: false, name: "one build", watching: false },
  ];

  const fixture = createCachedDeliveryUnitFixture();
  const root = path.dirname(fixture.good.tsconfig);
  /** A process that remembers no earlier delivery. */
  const deliver = (
    toolDirectory: string,
    fallbackToolDirectory: string | undefined,
    host: { failed: boolean; watching: boolean },
  ): string | undefined => {
    let record: string | undefined;
    notifyProjectRecord(
      {
        ...(fallbackToolDirectory === undefined
          ? {}
          : { fallbackToolDirectory }),
        register: (registration) => void (record = registration.record),
        toolDirectory,
        watching: host.watching,
      },
      { ...fixture.good },
      host.failed,
      () => [{ file: fixture.good.tsconfig }],
    );
    return record;
  };

  const ledger = new TestFailureLedger();
  try {
    let count = 0;
    for (const one of states)
      for (const other of states)
        for (const [index, host] of hosts.entries())
          ledger.row(`${one} ${other}, ${host.name}`, () => {
            const base = path.join(root, ".ttsc", `pair-${++count}`);
            const places = { first: one, second: other };
            const locked: string[] = [];
            for (const [place, state] of Object.entries(places)) {
              const directory = path.join(base, place);
              fs.mkdirSync(directory, { recursive: true });
              if (state === "blocked")
                fs.writeFileSync(path.join(directory, "records"), "a file");
              if (state !== "usable" && state !== "locked") continue;
              const record = deliver(directory, undefined, hosts[0]!)!;
              if (state === "locked") locked.push(record);
            }
            const answer = (): Answer => {
              try {
                const record = deliver(
                  path.join(base, "first"),
                  path.join(base, "second"),
                  host,
                );
                if (record === undefined) return "none";
                return path.relative(base, record).split(path.sep)[0] as Answer;
              } catch (error) {
                if (error instanceof TtscProjectRecordUnwritableError)
                  return "refusal";
                throw error;
              }
            };
            const expected = table[`${one} ${other}`]![index];
            const compare = (): void =>
              assert.equal(answer(), expected, "the place of the record");
            if (locked.length === 0) compare();
            else refusesWrites(locked, compare);
          });
  } finally {
    fixture.dispose();
  }
  ledger.throwIfFailed("a record went to the wrong place");
}
