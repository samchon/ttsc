import assert from "node:assert/strict";

import { createSignalProject } from "../../internal/createSignalProject";
import { openSignalHost } from "../../internal/openSignalHost";
import { refusesWrites } from "../../internal/refusesWrites";

/**
 * Verifies a change still runs a module whose own signal cannot be written.
 *
 * A build under another user leaves signals that the present one can only read.
 * Such a signal never moves, however often it is tried, and that of a restored
 * module is tried once. Every module depends on the project's signal as well.
 *
 * 1. Deliver all modules, make the signal of `b` refuse a write, and change the
 *    type that only `b` reads: assert that the project's signal moved.
 * 2. Do the same in a later session that delivered `a` alone, where the host
 *    restored `b` from its cache.
 *
 * @evidence contracts/testing.md#behavioral-verification The real bridge moves real signal files, and the files whose text changed are listed.
 * @evidence contracts/testing.md#independent-expectations Of the files `b` depends on, only the project's accepts a write.
 * @evidence contracts/testing.md#distinguishing-cases A delivered module is owed its run and a restored one is not, so they reach the signal by different paths. The same change with a writable signal moves that one alone.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project with a scripted clock and quiet watches; no host starts.
 */
export async function test_a_module_whose_signal_refuses_is_told_by_the_project(): Promise<void> {
  const project = createSignalProject();
  const signal = project.watched.get("b.ts")!;
  for (const [session, delivered] of [
    ["the session that delivered it", project.modules],
    ["a session that restored it", ["a.ts"]],
  ] as const) {
    const host = openSignalHost(project, { modules: true, passes: true });
    try {
      host.build(...delivered);
      project.moved();
      assert.deepEqual(host.hear("types.d.ts"), ["b.ts"], session);
      host.build(...delivered);
      project.moved();
      refusesWrites([signal], () =>
        assert.deepEqual(
          host.hear("types.d.ts"),
          ["project"],
          `the project's signal runs the module in ${session}`,
        ),
      );
    } finally {
      await host.bridge.close();
    }
  }
}
