import assert from "node:assert/strict";

import { authorWatchHosts } from "../../internal/authorWatchHosts";

/**
 * Verifies a watch hears of the files that repair a failed plugin load before
 * the build goes on without the plugins (samchon/ttsc#3903).
 *
 * A build that reported first could end before the watch listens, and a repair
 * saved in between would start no build.
 *
 * 1. Fail the load of the first cycle, which names one file, and hold the
 *    registration open: nothing runs until it is done.
 * 2. Repair the load: the next cycle asks the plugins again and passes.
 * 3. Fail a load that names no file: nothing is registered.
 *
 * @evidence contracts/testing.md#behavioral-verification The production session runs whole cycles; the case reads the order of its steps, what it registers and what it reports.
 * @evidence contracts/testing.md#independent-expectations The authored load names one file outside the project's sources, and the command log shows whether the compiler started.
 * @evidence contracts/testing.md#distinguishing-cases A load that fails with a file, one that passes and one that fails without a file.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned project; the load, the compiler and the host are supplied, so no process starts.
 */
export async function test_watch_session_registers_what_repairs_a_failed_plugin_load(): Promise<void> {
  const { at, lint, log, open, reported } = authorWatchHosts();
  const watch = open([lint]);
  const rules = at("rules", "shared.ts");
  const reload = { reload: true };
  const registered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const publications: (readonly string[] | undefined)[] = [];
  const publish = {
    onProjectInputs: ({ reloadFiles }: { reloadFiles?: readonly string[] }) =>
      void publications.push(reloadFiles),
  };
  try {
    // 1.
    watch.failSetup(new Error("the rules do not load"), [rules]);
    const cycle = watch.cycle(
      {},
      {
        onProjectInputs: async (snapshot) => {
          publish.onProjectInputs(snapshot);
          registered.resolve();
          await release.promise;
        },
      },
    );
    await Promise.race([registered.promise, cycle]);
    assert.deepEqual(log, ["load"], "the build waits for the registration");
    release.resolve();
    const failed = await cycle;
    assert.equal(failed.status, 2);
    assert.match(failed.stderr, /the rules do not load/);
    assert.deepEqual(publications, [[rules]]);

    // 2.
    watch.failSetup(undefined);
    watch.answer("lint", reported);
    assert.equal((await watch.cycle(reload, publish)).status, 0);
    assert.deepEqual(log.slice(0, 2), ["load", "lint starts check-serve"]);

    // 3.
    publications.length = 0;
    watch.failSetup(new Error("the plugin does not build"));
    const unnamed = await watch.cycle(reload, publish);
    assert.match(unnamed.stderr, /the plugin does not build/);
    assert.deepEqual(publications, []);
  } finally {
    release.resolve();
    await watch.session.close();
  }
}
