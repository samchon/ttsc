import assert from "node:assert/strict";
import type fs from "node:fs";
import path from "node:path";

import { PlaceWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/PlaceWatch";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a failed close cannot strand other watches (#3123).
 *
 * 1. Watch independent places and project inputs through recorded handles.
 * 2. Refuse one or two closes and inspect every attempt and original error.
 * 3. Close again. No handle should receive another call.
 *
 * @evidence contracts/testing.md#behavioral-verification Both owners register the handles and perform shutdown themselves.
 * @evidence contracts/testing.md#independent-expectations Each open supplies its own counter and the case supplies the failures.
 * @evidence contracts/testing.md#distinguishing-cases A single error retains identity. Multiple errors retain their order. Both leave all handles retired. Each row names its owner, so a failure of one hides nothing of the other.
 * @evidence contracts/testing.md#execution-ownership Temporary directories and in-process subscriptions need no native watch, thread or compiler.
 */
export function test_watch_shutdown_visits_every_subscription(): void {
  const directory = () =>
    TestProject.physicalPath(TestProject.tmpdir("ttsc-shutdown-"));
  const root = directory();
  const files = [directory(), directory(), directory()].map((parent) =>
    path.join(parent, "input.json"),
  );
  const ledger = new TestFailureLedger();
  for (const owner of ["places", "topology"] as const)
    for (const count of [1, 2])
      ledger.row(`${owner}, ${count} refused`, () => {
        const errors = Array.from(
          { length: count },
          (_, i) => new Error(`${i}`),
        );
        const visits: number[] = [];
        let attempts = 0;
        const open = () => {
          const index = visits.push(0) - 1;
          return {
            close: () => {
              visits[index] = visits[index]! + 1;
              const error = errors[attempts++];
              if (error !== undefined) throw error;
            },
            on: () => undefined,
          };
        };
        const watch =
          owner === "places"
            ? openPlaces(files, open)
            : openTopology(root, files, open);
        assert.ok(visits.length >= 3);
        let failure: unknown;
        try {
          watch.close();
        } catch (error) {
          failure = error;
        }
        assert.deepEqual(
          visits,
          visits.map(() => 1),
          "failed close stranded another subscription",
        );
        if (count === 1) assert.equal(failure, errors[0]);
        else {
          assert.ok(failure instanceof AggregateError);
          assert.equal(failure.errors.length, count);
          for (const [i, error] of errors.entries())
            assert.equal(failure.errors[i], error);
        }
        watch.close();
        assert.equal(attempts, visits.length);
      });
  ledger.throwIfFailed("a shutdown left a subscription behind");
}

type Open = () => { close: () => void; on: () => undefined };

function openPlaces(files: readonly string[], open: Open) {
  const watch = new PlaceWatch<{ path: string }>({
    hears: () => () => false,
    moved: () => false,
    onError: (error) => {
      throw error;
    },
    onMoved: () => [],
    openDirectoryWatch: open,
  });
  watch.expect(files.map((file) => ({ path: file })));
  watch.settle();
  return watch;
}

function openTopology(root: string, files: string[], open: Open) {
  const watch = new WatchTopology(
    { cwd: root, files: [], projectRoot: root },
    {
      onError: (_location, error) => {
        throw error;
      },
      onInputChange: () => assert.fail("unexpected change"),
      onTopologyChange: () => assert.fail("unexpected topology change"),
    },
    open,
    open as unknown as typeof fs.watch,
  );
  watch.setProjectInputs({ files, globs: [], root });
  return watch;
}
