import { TestUnpluginRuntime } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";

import { createCacheProject } from "../../../../internal/unplugin/internal/transform-project-cache/createCacheProject";
import { projectModules } from "../../../../internal/unplugin/internal/transform-project-cache/projectModules";

/**
 * Verifies the Rollup adapter disposes its generation at the right boundary.
 *
 * `buildEnd` disposes only for a one-shot build, because Rollup's watcher
 * repeats a build phase and disposing on that repeat is samchon/ttsc#1301.
 * `this.meta.watchMode` is what separates them, so it is exercised in both
 * positions rather than assumed.
 *
 * 1. Deliver a module in a first build and assert one compile.
 * 2. End a watching build, start another, and assert the generation is reused,
 *    then fire `closeWatcher` and assert it is disposed.
 * 3. End a one-shot build and assert the next build compiles again.
 *
 * @evidence contracts/testing.md#behavioral-verification Watching buildEnd preserves one compile, closeWatcher forces two, and one-shot buildEnd forces three.
 * @evidence contracts/testing.md#independent-expectations Native run-log count exposes retention/disposal independent of identical transformed output.
 * @evidence contracts/testing.md#distinguishing-cases Watch phase end versus watcher teardown versus one-shot phase end.
 * @evidence contracts/testing.md#execution-ownership Promoted native-plugin E2E entry test_rollup_disposes_at_the_right_boundary is invoked by unpluginBoundaries under unplugin.rollup-lifecycle (via runCandidateBoundaries); its body owns the cases above.
 * @evidence contracts/e2e.md#necessary-boundary Built Rollup hooks and real native generation execute with explicitly supplied watchMode, not live watch dispatch.
 * @evidence contracts/e2e.md#shared-execution Related deliveries reuse fixture and loaded adapter; additional passes/builds own the lifecycle, configuration or host differences above. Fixture builders reuse native artifacts through shared TTSC_CACHE_DIR.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Standalone execution creates two original modules; a supplied project follows prior child closes and preserves the same two-module inputs. Counts are measured from its observed log baseline. Awaited closeWatcher in finally closes the captured owner on success or failure; this is not a live Rollup watcher or descendant join certificate.
 * @evidence contracts/e2e.md#preserved-coverage Retained assertions: watching buildEnd preserves one compile, closeWatcher forces two, and one-shot buildEnd forces three. No portable assertion is transferred or waived; the stated boundary and oracle limitations remain.
 */
export async function test_rollup_disposes_at_the_right_boundary(prepared?: {
  root: string;
  runLog: string;
}): Promise<void> {
  const unpluginRollup =
    await TestUnpluginRuntime.loadUnpluginAdapter("rollup");
  const plugin: any = [unpluginRollup()]
    .flat()
    .find((entry: any) => entry?.name === "ttsc-unplugin");
  assert.ok(plugin, "the rollup adapter must expose the ttsc plugin object");
  const project = prepared ?? createCacheProject({ fileCount: 2 });
  const modules = projectModules(project.root);
  assert.equal(
    modules.length,
    2,
    "Rollup teardown keeps the original two-module input",
  );
  const baseline = fs.existsSync(project.runLog)
    ? fs.readFileSync(project.runLog, "utf8").length
    : 0;
  const compiles = () =>
    (fs.existsSync(project.runLog)
      ? fs.readFileSync(project.runLog, "utf8").length
      : 0) - baseline;
  const invoke = (hook: any, context: object, ...args: unknown[]): unknown =>
    typeof hook === "function"
      ? hook.apply(context, args)
      : hook?.handler?.apply(context, args);
  const deliver = (file: string) =>
    invoke(
      plugin.transform,
      { addWatchFile: () => undefined },
      fs.readFileSync(file, "utf8"),
      file,
    );

  try {
    await invoke(plugin.buildStart, {});
    assert.ok(await deliver(modules[0]!));
    assert.equal(compiles(), 1);

    // A watching session must not dispose at the end of a build phase.
    await invoke(plugin.buildEnd, { meta: { watchMode: true } });
    await invoke(plugin.buildStart, {});
    assert.ok(await deliver(modules[0]!));
    assert.equal(
      compiles(),
      1,
      "a watching Rollup rebuild must reuse the generation",
    );

    // Its teardown must.
    await invoke(plugin.closeWatcher, {});
    await invoke(plugin.buildStart, {});
    assert.ok(await deliver(modules[0]!));
    assert.equal(compiles(), 2, "closeWatcher must dispose the generation");

    // A one-shot build has no closeWatcher, so its build phase ending is the
    // boundary instead.
    await invoke(plugin.buildEnd, { meta: { watchMode: false } });
    await invoke(plugin.buildStart, {});
    assert.ok(await deliver(modules[0]!));
    assert.equal(
      compiles(),
      3,
      "a one-shot Rollup build must dispose at buildEnd",
    );
  } finally {
    await invoke(plugin.closeWatcher, {});
  }
}
