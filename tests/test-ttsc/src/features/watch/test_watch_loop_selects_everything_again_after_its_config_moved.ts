import assert from "node:assert/strict";
import fs from "node:fs";

import { AuthoredWatchLoop } from "../../internal/AuthoredWatchLoop";

/**
 * Verifies a config that was edited, deleted or created anew makes the next
 * build select everything again.
 *
 * The config decides the sources, the options and the plugins, so nothing the
 * last build selected may stand.
 *
 * 1. Edit it, delete it, create it again and edit it again: each starts a build
 *    that is told to reload, also after the one that found no config.
 * 2. Edit a source: the build is told of that source alone.
 *
 * @evidence contracts/testing.md#behavioral-verification The real loop runs with the real topology over a real project; the builds it starts and their change records are observed.
 * @evidence contracts/testing.md#independent-expectations Each expected change record is written beside the move of the config that causes it.
 * @evidence contracts/testing.md#distinguishing-cases An edit before and after the file was recreated, a deletion, a creation, and an edit of a source.
 * @evidence contracts/testing.md#execution-ownership The unit owns its temporary project; events, builds and signals are supplied, so no process, thread or native watcher starts.
 */
export async function test_watch_loop_selects_everything_again_after_its_config_moved(): Promise<void> {
  const [project] = await AuthoredWatchLoop.projects(1);
  const watch = AuthoredWatchLoop.open(project!);
  try {
    // 1.
    await watch.settle();
    const text = fs.readFileSync(watch.config, "utf8");
    for (const [name, event, move] of [
      [
        "edited",
        "change",
        () => fs.writeFileSync(watch.config, text.replace("{", "{ ")),
      ],
      ["deleted", "rename", () => fs.rmSync(watch.config)],
      ["recreated", "rename", () => fs.writeFileSync(watch.config, text)],
      [
        "edited again",
        "change",
        () => fs.writeFileSync(watch.config, text.replace("{", "{  ")),
      ],
    ] as const) {
      watch.builds.length = 0;
      if (name === "deleted")
        watch.next(() => {
          throw new Error("no config");
        });
      const before = await watch.settle();
      move();
      watch.deliver(watch.config, event);
      assert.ok((await watch.settle()) > before, `${name} builds`);
      assert.deepEqual(watch.builds[0], { reload: true }, name);
    }

    // 2.
    watch.builds.length = 0;
    watch.edit("main.ts");
    await watch.settle();
    assert.deepEqual(watch.builds.at(-1)!.changed, [watch.at("main.ts")]);
  } finally {
    await watch.stop();
  }
}
