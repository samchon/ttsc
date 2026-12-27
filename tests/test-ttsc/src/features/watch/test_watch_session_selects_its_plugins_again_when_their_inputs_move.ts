import assert from "node:assert/strict";
import path from "node:path";

import type { RunBuildOptions } from "../../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import type { ITtscProjectInputSnapshot } from "../../../../../packages/ttsc/src/structures/internal/ITtscProjectInputSnapshot";
import { authorWatchHosts } from "../../internal/authorWatchHosts";

/**
 * Verifies a watch session keeps its hosts while the population of project
 * inputs stands, and selects its plugins again when any part of it moved.
 *
 * A host that started for other inputs reports what they decided then, and one
 * that is started again without need loads the whole Program again.
 *
 * 1. Compare complete and partial reports of the same source edit.
 * 2. Move an input: the population is asked for and published. An equal one keeps
 *    the host; one with another file loads the plugins and starts it again.
 * 3. Move each part of the population while its size stays, and let each gain only
 *    a last entry: every one loads the plugins once.
 *
 * @evidence contracts/testing.md#behavioral-verification The production session runs whole cycles; the host, the inputs command and the plugin load are supplied and record what they were asked.
 * @evidence contracts/testing.md#independent-expectations Each load, start and publication follows from whether the authored population equals the one before.
 * @evidence contracts/testing.md#distinguishing-cases An equal population beside one that moved in each of its members, by another value and by one more entry.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned project; no host, compiler or plugin build starts.
 */
export async function test_watch_session_selects_its_plugins_again_when_their_inputs_move(): Promise<void> {
  const { at, lint, log, open, reported, root, sources } = authorWatchHosts();
  const watch = open([
    {
      ...lint,
      capabilities: { ...lint.capabilities, projectInputs: true },
    },
  ]);
  try {
    const population = (...files: string[]): ITtscProjectInputSnapshot => ({
      files,
      globs: [],
      root,
    });
    const published: string[][] = [];
    const options: RunBuildOptions = {
      onProjectInputs: ({ files }) => {
        log.push("published");
        published.push(files.map((file) => path.basename(file)));
      },
    };
    watch.answer("lint", ...Array.from({ length: 5 }, () => reported));

    // 1. The population stands while only sources change.
    watch.snapshots.push(population(at("rules.json")));
    await watch.cycle({}, options);
    assert.deepEqual(log, [
      "load",
      "lint runs project-inputs",
      "published",
      "lint starts check-serve",
      "lint {}",
    ]);
    const edit = { changed: [sources[0]] };
    await watch.cycle({ ...edit, complete: true }, options);
    assert.deepEqual(log, ['lint {"changed":["a.ts"],"complete":true}']);

    // The same path can accompany an unnamed project input (#3061).
    await watch.cycle(edit, options);
    assert.deepEqual(log, [
      "lint runs project-inputs",
      "published",
      'lint {"changed":["a.ts"]}',
    ]);

    // 2. An equal population keeps the host, and another one does not.
    await watch.cycle({ external: [at("rules.json")] }, options);
    assert.deepEqual(log, [
      "lint runs project-inputs",
      "published",
      'lint {"external":["rules.json"]}',
    ]);
    watch.snapshots.push(population(at("rules.json"), at("more.json")));
    await watch.cycle({ external: [at("rules.json")] }, options);
    assert.deepEqual(log, [
      "lint runs project-inputs",
      "published",
      "lint exits",
      "load",
      "lint runs project-inputs",
      "published",
      "lint starts check-serve",
      "lint {}",
    ]);
    assert.deepEqual(published.at(-1)!.sort(), ["more.json", "rules.json"]);

    // 3. Each part of the population counts, though its size stays, and so does
    // one that only gains a last entry.
    let current = population(at("rules.json"), at("more.json"));
    const moves: Partial<ITtscProjectInputSnapshot>[] = [
      {
        globs: [`${at("one")}/*.md`],
        reloadDirectories: [at("one")],
        reloadDirectoryEntries: { [at("one")]: ["first"] },
        reloadFiles: [at("one.mjs")],
      },
      { files: [at("rules.json"), at("other.json")] },
      { globs: [`${at("two")}/*.md`] },
      { reloadFiles: [at("two.mjs")] },
      { reloadDirectoryEntries: { [at("one")]: ["second"] } },
      { reloadDirectoryEntries: undefined },
      { reloadDirectories: [at("two")] },
      { files: [at("rules.json"), at("other.json"), at("z.json")] },
      { globs: [`${at("two")}/*.md`, `${at("z")}/*.md`] },
      { reloadFiles: [at("two.mjs"), at("z.mjs")] },
      { reloadDirectories: [at("two"), at("z")] },
    ];
    for (const moved of moves) {
      const name = Object.keys(moved).join();
      current = { ...current, ...moved };
      watch.snapshots.push(current);
      await watch.cycle({ external: [at("rules.json")] }, options);
      assert.ok(log.includes("load"), name);
      await watch.cycle({ external: [at("rules.json")] }, options);
      assert.ok(!log.includes("load"), name);
    }
  } finally {
    await watch.session.close();
  }
}
