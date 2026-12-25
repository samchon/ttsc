import assert from "node:assert/strict";

import { shouldRefreshProjectInputTopology } from "../../../../../packages/ttsc/src/compiler/internal/build/shouldRefreshProjectInputTopology";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import { PendingResidentCheckWatchChanges } from "../../../../../packages/ttsc/src/launcher/internal/PendingResidentCheckWatchChanges";

/**
 * Verifies warm watch cycles skip native project-input discovery on pure
 * Program source edits while refreshing on external, invalidating, reload or
 * unclassified transitions.
 *
 * Re-spawning `project-inputs` on every TypeScript source edit repeats
 * pre-Program configuration discovery on every save. Only check-stage plugins
 * declaring `projectInputs` can contribute topology, and pure source edits
 * cannot move their declarations.
 *
 * 1. Check that selections without a `projectInputs`-capable check plugin never
 *    refresh regardless of snapshot or change state.
 * 2. Mix a source edit with an unnamed event in either order. Check that only
 *    the next complete source batch can reuse the baseline.
 * 3. Check that missing snapshots, external project inputs, membership
 *    invalidation, reloads and unclassified empty changes all force refresh.
 * 4. Check that a delegated project's change alone skips it once a baseline is
 *    held.
 *
 * @evidence contracts/testing.md#behavioral-verification Invokes shouldRefreshProjectInputTopology directly over authored plugin capability lists and watch change payloads, verifying every true/false branch.
 * @evidence contracts/testing.md#independent-expectations Expected booleans are authored literals derived from the pre-Program `ProjectInputs` contract without reading session internals.
 * @evidence contracts/testing.md#distinguishing-cases The same named source edit needs discovery alongside an unnamed event in either order and skips it in the next batch. Other cases isolate capabilities, snapshot presence, external edits, invalidation, reload and delegation.
 * @evidence contracts/testing.md#execution-ownership The test-ttsc unit runner calls this named export directly with no process or filesystem side effects.
 */
export function test_should_refresh_project_input_topology_skips_pure_source_edits(): void {
  const transformPlugin = plugin("transform", true);
  const plainCheckPlugin = plugin("check", false);
  const inputCheckPlugin = plugin("check", true);

  assert.equal(
    shouldRefreshProjectInputTopology({
      plugins: [],
      hasSnapshot: false,
      change: {},
    }),
    false,
  );
  assert.equal(
    shouldRefreshProjectInputTopology({
      plugins: [transformPlugin, plainCheckPlugin],
      hasSnapshot: false,
      change: {},
    }),
    false,
  );

  // First cycle without a baseline must refresh.
  assert.equal(
    shouldRefreshProjectInputTopology({
      plugins: [inputCheckPlugin],
      hasSnapshot: false,
      change: { changed: ["/proj/src/a.ts"], complete: true },
    }),
    true,
  );

  // Pure Program source edits reuse the published baseline.
  assert.equal(
    shouldRefreshProjectInputTopology({
      plugins: [inputCheckPlugin, transformPlugin],
      hasSnapshot: true,
      change: { changed: ["/proj/src/a.ts", "/proj/src/b.ts"], complete: true },
    }),
    false,
  );

  const edit = { kind: "compiler", path: "/proj/src/a.ts" } as const;
  for (const unnamed of [{ kind: "project" }, undefined] as const) {
    for (const events of [
      [edit, unnamed],
      [unnamed, edit],
    ]) {
      const pending = new PendingResidentCheckWatchChanges();
      const refresh = () =>
        shouldRefreshProjectInputTopology({
          plugins: [inputCheckPlugin],
          hasSnapshot: true,
          change: pending.take(),
        });
      for (const event of events) pending.push(event);
      assert.equal(refresh(), true, "a named edit hid an unnamed event");
      pending.push(edit);
      assert.equal(refresh(), false, "a complete source edit ran discovery");
    }
  }

  // External rule inputs, membership invalidation, reload and empty wakeups refresh.
  assert.equal(
    shouldRefreshProjectInputTopology({
      plugins: [inputCheckPlugin],
      hasSnapshot: true,
      change: {
        changed: ["/proj/docs/spec.md"],
        complete: true,
        external: ["/proj/docs/spec.md"],
      },
    }),
    true,
  );
  assert.equal(
    shouldRefreshProjectInputTopology({
      plugins: [inputCheckPlugin],
      hasSnapshot: true,
      change: {
        changed: ["/proj/src/added.ts"],
        complete: true,
        invalidate: true,
      },
    }),
    true,
  );
  assert.equal(
    shouldRefreshProjectInputTopology({
      plugins: [inputCheckPlugin],
      hasSnapshot: true,
      change: { reload: true },
    }),
    true,
  );
  assert.equal(
    shouldRefreshProjectInputTopology({
      plugins: [inputCheckPlugin],
      hasSnapshot: true,
      change: {},
    }),
    true,
  );

  // Only a delegated workspace project changed: nothing the root's rules read.
  assert.equal(
    shouldRefreshProjectInputTopology({
      plugins: [inputCheckPlugin],
      hasSnapshot: true,
      change: { delegated: true },
    }),
    false,
  );
  assert.equal(
    shouldRefreshProjectInputTopology({
      plugins: [inputCheckPlugin],
      hasSnapshot: false,
      change: { delegated: true },
    }),
    true,
  );
}

function plugin(
  stage: "check" | "transform",
  projectInputs: boolean,
): ITtscLoadedNativePlugin {
  return {
    binary: `/plugins/${stage}`,
    capabilities: { projectInputs },
    config: {},
    kind: "executable",
    name: `@ttsc/${stage}`,
    source: `/sources/${stage}`,
    stage,
  };
}
