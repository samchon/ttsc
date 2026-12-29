import assert from "node:assert/strict";
import fs from "node:fs";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { passClock } from "../../../../utils/src/internal/passClock";
import { authorWorkspaceEmits } from "../../internal/authorWorkspaceEmits";

/**
 * Verifies a package load that writes a file and fails does not keep a watch
 * building without end (samchon/ttsc#3903).
 *
 * A file that changed while the failed load read it can be an edit that the
 * load missed, so the watch asks for another cycle. The load may have written
 * it itself, and then the next cycle finds the same again.
 *
 * These are the cycles that the session asks for. What the watch itself hears
 * of a file that it follows is decided in
 * `test_watch_loop_rests_after_loads_that_write_their_inputs`.
 *
 * 1. Let each load leave a file under a new name: three cycles in a row ask for
 *    another one, and the next do not.
 * 2. Let each load write the same file again: the count is equal. Every cycle
 *    after a failed one selects the project again and has forgotten the file.
 * 3. Between the two, let one load fail without writing: it asks for nothing, and
 *    the count starts again.
 *
 * @evidence contracts/testing.md#behavioral-verification The production session and planner run whole cycles over a real workspace, and the case counts the cycles they ask for.
 * @evidence contracts/testing.md#independent-expectations The authored load writes the files. The limit is the one a descriptor of the root project has.
 * @evidence contracts/testing.md#distinguishing-cases A session without a limit asks in every cycle, and one that forgets its count with the selection does so too. New names, one name and no writing stand against each other.
 * @evidence contracts/testing.md#execution-ownership One in-process unit owns its temporary workspace; no compiler, host or plugin build starts.
 */
export async function test_a_failing_package_load_that_writes_asks_for_few_cycles(): Promise<void> {
  const watch = authorWorkspaceEmits();
  const { at, engine, entry, seen, state, steps } = watch;
  const failures = new TestFailureLedger();
  state.program = [engine, entry];
  const standing = at("packages", "engine", "standing.json");
  fs.writeFileSync(standing, "{}");
  /** Run one cycle as the launcher does after a build that threw. */
  const asks = async (load: () => string): Promise<number> => {
    state.failingLoad = () => [load()];
    seen.stale = 0;
    await assert.rejects(
      steps({ changed: [entry], reload: true }),
      /the package does not load/,
    );
    return seen.stale;
  };
  try {
    for (const [name, nameOf] of [
      ["a new file in every load", (count: number) => `made-${count}.json`],
      ["the same file in every load", () => "made.json"],
    ] as const)
      await failures.rowAsync(name, async () => {
        // Whatever stands must be older than a load doubts.
        passClock(Date.now() + 100);
        assert.equal(await asks(() => standing), 0, "a file that stands");
        const asked: number[] = [];
        for (let count = 1; count <= 5; ++count)
          asked.push(
            await asks(() => {
              const file = at("packages", "engine", nameOf(count));
              fs.writeFileSync(file, `${count}`);
              return file;
            }),
          );
        assert.deepEqual(asked, [1, 1, 1, 0, 0]);
      });
  } finally {
    await watch.close();
  }
  failures.throwIfFailed("A failing load keeps the watch building");
}
