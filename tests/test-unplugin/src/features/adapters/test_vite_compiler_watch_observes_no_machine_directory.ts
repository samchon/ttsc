import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createViteServeInputWatch } from "../../../../../packages/unplugin/src/core/vite/createViteServeInputWatch";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the Vite serve watcher opens no observer on the project root's
 * ancestors, while a sibling package keeps its own (samchon/ttsc#1411).
 *
 * TypeScript-Go probes `node_modules` in every ancestor of the project, so the
 * missing inputs a transform reports include `<ancestor>/node_modules/...`.
 * Rooting a recursive observer at their nearest existing directory watched the
 * user's home or `AppData` directory, and on Windows it did so inside the dev
 * server process, where Node's fs-event backend aborted it. Such an input is
 * now polled; an input in a sibling package, which is not an ancestor, still
 * gets a native scope.
 *
 * 1. Register a missing probe in an ancestor's `node_modules` and a file in a
 *    sibling package through a watch seam that records every scope root.
 * 2. Assert no scope was opened on an ancestor of the project, and the sibling
 *    package got one.
 * 3. Create the missing probe, tick the poll, and assert the importer is
 *    invalidated.
 * 4. Repeat with the project named through a link, and assert no scope was opened
 *    on an ancestor of its physical directory either.
 *
 * @evidence contracts/testing.md#behavioral-verification
 *   Registers an ancestor missing probe and sibling declaration; asserts no ancestor observer, a sibling scope and poll-driven invalidation when the missing probe appears.
 * @evidence contracts/testing.md#independent-expectations
 *   Observers must not encompass project ancestors while a separate sibling retains its scope. The authored missing probe becomes present and must invalidate the literal importer.
 * @evidence contracts/testing.md#distinguishing-cases
 *   Contrasts dangerous ancestor scopes with legitimate siblings and absent/present probes; both scope recording and resulting importer invalidation are asserted.
 * @evidence contracts/testing.md#execution-ownership
 *   test_vite_compiler_watch_observes_no_machine_directory calls createViteServeInputWatch.attach/replace, captures every scope and ticks its ancestor-probe poll; this entry owns sibling/ancestor outcomes and finally disposal, without native observation.
 */
export async function test_vite_compiler_watch_observes_no_machine_directory(): Promise<void> {
  const workspace = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-vite-watch-machine-"),
  );
  const root = path.join(workspace, "apps", "web");
  const sibling = path.join(workspace, "packages", "shared");
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(sibling, { recursive: true });
  const shared = path.join(sibling, "index.d.ts");
  fs.writeFileSync(shared, "export declare const shared: 1;\n");
  const probe = path.join(
    workspace,
    "apps",
    "node_modules",
    "dep",
    "index.d.ts",
  );
  await assertNoAncestorScope(root, probe, shared);
  // The project can be named through a link that lies outside its ancestors.
  fs.rmSync(path.join(workspace, "apps", "node_modules"), { recursive: true });
  const alias = path.join(sibling, "alias");
  fs.symlinkSync(
    root,
    alias,
    process.platform === "win32" ? "junction" : "dir",
  );
  await assertNoAncestorScope(alias, probe);
}

/**
 * Register a missing probe in an ancestor's `node_modules`, with or without a
 * sibling's file, and require the scopes that open and the probe's poll.
 */
async function assertNoAncestorScope(
  root: string,
  probe: string,
  shared?: string,
): Promise<void> {
  const opened: string[] = [];
  const invalidated = new Set<string>();
  let poll: (() => void) | undefined;
  const watch = createViteServeInputWatch({
    poll(listener) {
      poll = listener;
      return { close: () => (poll = undefined) };
    },
    watch(scope) {
      opened.push(path.resolve(scope));
      return { close: () => undefined };
    },
  });
  const importer = path.join(root, "main.ts").replace(/\\/g, "/");
  watch.attach({
    config: { root },
    moduleGraph: {
      getModulesByFile: (file) =>
        file === importer ? new Set([{ file }]) : undefined,
      invalidateModule: (node) =>
        invalidated.add((node as { file: string }).file),
    },
  });
  try {
    watch.replace(importer, [
      { file: probe },
      ...(shared === undefined ? [] : [{ file: shared }]),
    ]);
    assert.deepEqual(
      [...opened].sort(),
      [root, ...(shared === undefined ? [] : [path.dirname(shared)])]
        .map((scope) => path.resolve(scope))
        .sort(),
      "only the project and literal sibling scope may open, never an ancestor",
    );

    assert.ok(poll, "the polled probe must keep the shared poll open");
    fs.mkdirSync(path.dirname(probe), { recursive: true });
    fs.writeFileSync(probe, "export {};\n");
    for (let tick = 0; tick < 4 && invalidated.size === 0; tick += 1) poll();
    assert.deepEqual(
      [...invalidated],
      [importer],
      "an ancestor probe that appears must still invalidate its importer",
    );
  } finally {
    await watch.dispose();
  }
}
