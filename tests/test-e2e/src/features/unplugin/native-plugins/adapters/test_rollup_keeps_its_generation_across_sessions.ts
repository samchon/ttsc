import { TestUnpluginRuntime } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";

import { createCacheProject } from "../../../../internal/unplugin/internal/transform-project-cache/createCacheProject";
import { projectModules } from "../../../../internal/unplugin/internal/transform-project-cache/projectModules";

/**
 * Verifies the Rollup adapter compiles an unchanged program once across its
 * sessions.
 *
 * Rollup's watcher repeats a build phase, and disposing on that repeat is
 * samchon/ttsc#1301. A config array runs one build after another in one
 * process, and disposing between them compiled the program once per entry
 * (samchon/ttsc#2568). `this.meta.watchMode` separates the two sessions, so
 * both ends are fired with the value Rollup hands them.
 *
 * 1. Deliver a module in a watching build, rebuild, and assert one compile.
 * 2. Close the watcher, run one-shot builds of this plugin and of a second
 *    instance with equal options, and assert still one compile.
 * 3. Edit the other module and assert the next build compiles once more.
 *
 * @evidence contracts/testing.md#behavioral-verification A watching rebuild, a closed watcher, a one-shot end and a second plugin instance each keep one compile; an edited input raises it to two.
 * @evidence contracts/testing.md#independent-expectations The native run log exposes each compile independently of the identical transformed output.
 * @evidence contracts/testing.md#distinguishing-cases Watch phase end, watcher teardown, one-shot phase end and another instance keep the generation; a changed sibling input does not.
 * @evidence contracts/testing.md#execution-ownership Promoted native-plugin E2E entry test_rollup_keeps_its_generation_across_sessions is invoked by unpluginBoundaries under unplugin.rollup-lifecycle; its body owns the cases above. The unit test_build_cache_leases_follow_compiler_and_session_ownership owns when the lease finally disposes the cache.
 * @evidence contracts/e2e.md#necessary-boundary Built Rollup hooks and a real native generation execute with explicitly supplied watchMode, not live watch dispatch.
 * @evidence contracts/e2e.md#shared-execution All sessions reuse one fixture and the loaded adapter; the sessions are the contrast. Fixture builders reuse native artifacts through shared TTSC_CACHE_DIR.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The case creates its own two-module project, whose configuration path is part of every cache key. Each begun session ends in the body or in finally; this is not a live Rollup watcher or descendant join certificate.
 * @evidence contracts/e2e.md#preserved-coverage The watching rebuild keeps its one-compile assertion. The former second and third compile after closeWatcher and buildEnd are now the reuse samchon/ttsc#2568 asks for, and the edited input keeps a recompile in the case.
 */
export async function test_rollup_keeps_its_generation_across_sessions(): Promise<void> {
  const unpluginRollup =
    await TestUnpluginRuntime.loadUnpluginAdapter("rollup");
  const create = (): any => {
    const plugin = [unpluginRollup()]
      .flat()
      .find((entry: any) => entry?.name === "ttsc-unplugin");
    assert.ok(plugin, "the rollup adapter must expose the ttsc plugin object");
    return plugin;
  };
  const project = createCacheProject({ fileCount: 2 });
  const modules = projectModules(project.root);
  assert.equal(modules.length, 2, "one module is delivered and one is edited");
  const compiles = () =>
    fs.existsSync(project.runLog)
      ? fs.readFileSync(project.runLog, "utf8").length
      : 0;
  const invoke = (hook: any, context: object, ...args: unknown[]): unknown =>
    typeof hook === "function"
      ? hook.apply(context, args)
      : hook?.handler?.apply(context, args);
  const context = (watchMode: boolean) => ({
    addWatchFile: () => undefined,
    meta: { rollupVersion: "4.0.0", watchMode },
  });
  const build = async (plugin: any, watchMode: boolean): Promise<void> => {
    await invoke(plugin.buildStart, context(watchMode));
    try {
      assert.ok(
        await invoke(
          plugin.transform,
          context(watchMode),
          fs.readFileSync(modules[0]!, "utf8"),
          modules[0]!,
        ),
      );
    } finally {
      await invoke(plugin.buildEnd, context(watchMode));
    }
  };

  const plugin = create();
  try {
    await build(plugin, true);
    assert.equal(compiles(), 1);
    await build(plugin, true);
    assert.equal(
      compiles(),
      1,
      "a watching Rollup rebuild must reuse the generation",
    );
  } finally {
    await invoke(plugin.closeWatcher, context(true));
  }

  await build(plugin, false);
  await build(plugin, false);
  assert.equal(
    compiles(),
    1,
    "a build after another session must reuse its generation",
  );
  await build(create(), false);
  assert.equal(
    compiles(),
    1,
    "another instance with equal options must reuse the generation",
  );

  fs.appendFileSync(modules[1]!, "// edited\n", "utf8");
  await build(plugin, false);
  assert.equal(compiles(), 2, "an edited input must compile again");
}
