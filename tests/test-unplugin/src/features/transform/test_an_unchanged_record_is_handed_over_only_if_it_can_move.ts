import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { projectSignals } from "../../../../../packages/unplugin/src/core/bridge/projectSignals";
import { TtscProjectRecordUnwritableError } from "../../../../../packages/unplugin/src/core/transform/errors/TtscProjectRecordUnwritableError";
import type { TtscProjectRegistration } from "../../../../../packages/unplugin/src/core/transform/watch/TtscProjectRegistration";
import { notifyProjectRecord } from "../../../../../packages/unplugin/src/core/transform/watch/notifyProjectRecord";
import { refusesWrites } from "../../internal/refusesWrites";
import { createCachedDeliveryUnitFixture } from "../../internal/transform-project-cache/createCachedDeliveryUnitFixture";

/**
 * Verifies a host is handed no record that a later change could not move,
 * although the record already says the right thing.
 *
 * A build under another user leaves the record and its signal to a user who can
 * only read them. An unchanged project needs no write, so the refusal showed
 * only at the first edit, which then moved nothing and left stale modules.
 *
 * 1. Write the record of a project and its signal, and make one of the two refuse
 *    a write.
 * 2. Deliver an equal generation of a watching host with a second place, and
 *    assert that the host takes the record there.
 * 3. Deliver it without a second place: a watching host is refused, and a one-shot
 *    host, which proves the record at its next start, still takes it.
 * 4. Allow the write again and assert that the first place serves.
 *
 * @evidence contracts/testing.md#behavioral-verification The real publication runs over real files, and the record each host is handed is compared.
 * @evidence contracts/testing.md#independent-expectations Only a record the adapter can write can move, as the invalidation reference states, so the place that refuses is passed over.
 * @evidence contracts/testing.md#distinguishing-cases The record and the signal refuse apart. A watching and a one-shot host, with and without a second place, take different answers from the same files.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over literal generations and a temporary project; no compiler or host starts.
 */
export function test_an_unchanged_record_is_handed_over_only_if_it_can_move(): void {
  const fixture = createCachedDeliveryUnitFixture();
  const root = path.dirname(fixture.good.tsconfig);
  const toolDirectory = path.join(root, ".ttsc", "first");
  const fallbackToolDirectory = path.join(root, ".ttsc", "second");
  /** A new process delivers the project: nothing is remembered between two. */
  const deliver = (host: {
    fallbackToolDirectory?: string;
    watching: boolean;
  }): string | undefined => {
    const handed: TtscProjectRegistration[] = [];
    notifyProjectRecord(
      {
        ...host,
        register: (registration) => void handed.push(registration),
        toolDirectory,
      },
      { ...fixture.good },
      false,
      () => [{ file: fixture.good.tsconfig }],
    );
    return handed[0]?.record;
  };
  try {
    const record = deliver({ watching: true })!;
    const signal = projectSignals.ofProject(record);
    projectSignals.ensure(signal, "");
    const second = path.join(
      fallbackToolDirectory,
      path.relative(toolDirectory, record),
    );
    for (const [name, file] of [
      ["record", record],
      ["signal", signal],
    ] as const)
      refusesWrites([file], () => {
        const before = fs.readFileSync(record, "utf8");
        for (const watching of [true, false])
          assert.equal(
            deliver({ fallbackToolDirectory, watching }),
            second,
            `an unchanged ${name} that refuses a write is passed over`,
          );
        assert.throws(
          () => deliver({ watching: true }),
          (error) =>
            error instanceof TtscProjectRecordUnwritableError &&
            error.record === record,
        );
        assert.equal(deliver({ watching: false }), record);
        assert.equal(fs.readFileSync(record, "utf8"), before);
      });
    assert.equal(deliver({ fallbackToolDirectory, watching: true }), record);
  } finally {
    fixture.dispose();
  }
}
