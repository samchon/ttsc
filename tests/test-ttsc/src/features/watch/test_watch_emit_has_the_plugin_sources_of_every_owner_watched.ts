import assert from "node:assert/strict";

import { authorWorkspaceEmits } from "../../internal/authorWorkspaceEmits";

/**
 * Verifies the watch is told of the Go sources of the project's own plugins and
 * of its packages' together, once for each change of the set.
 *
 * Each telling replaces the one before it. A package told of alone would end
 * the watch of the project's own plugins.
 *
 * 1. Let a package join: the project's own sources are told first, then both, with
 *    the workspaces they come from. While it stays, nothing is told.
 * 2. Let it leave: its last emit tells nothing, the next cycle the project's own
 *    sources alone, and the one after it nothing.
 *
 * @evidence contracts/testing.md#behavioral-verification The production session, plan and compiler lane run whole cycles over a real workspace; the plugin load is supplied, and what the watch is told is recorded.
 * @evidence contracts/testing.md#independent-expectations Each set follows from which authored owners the cycle used.
 * @evidence contracts/testing.md#distinguishing-cases A joined, a stable, a leaving, a left and an absent package.
 * @evidence contracts/testing.md#execution-ownership One in-process unit owns its temporary workspace; no compiler, host or plugin build starts.
 */
export async function test_watch_emit_has_the_plugin_sources_of_every_owner_watched(): Promise<void> {
  const watch = authorWorkspaceEmits();
  const { engine, entry, save, seen, state } = watch;
  try {
    const own: (typeof seen.published)[number] = [["lint"], ["lint"]];
    const joint: typeof own = [
      ["lint", "plugin"],
      ["lint", "plugin"],
    ];
    for (const [step, files, expected] of [
      // 1.
      ["a joined package", [engine, entry], [own, joint]],
      ["the same package", [engine, entry], []],
      // 2.
      ["the host's last emit", [entry], []],
      ["a left package", [entry], [own]],
      ["none any more", [entry], []],
    ] satisfies [string, string[], typeof seen.published][]) {
      state.program = files;
      await save({ changed: [entry], reload: step === "a joined package" }, [
        { transform: "lint" },
      ]);
      assert.deepEqual(seen.published, expected, step);
    }
  } finally {
    await watch.close();
  }
}
