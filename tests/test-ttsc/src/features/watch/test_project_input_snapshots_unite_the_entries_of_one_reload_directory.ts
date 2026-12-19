import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { mergeProjectInputSnapshots } from "../../../../../packages/ttsc/src/compiler/internal/build/mergeProjectInputSnapshots";
import { parseProjectInputSnapshot } from "../../../../../packages/ttsc/src/compiler/internal/build/parseProjectInputSnapshot";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import type { ITtscProjectInputSnapshot } from "../../../../../packages/ttsc/src/structures/internal/ITtscProjectInputSnapshot";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies merging project inputs observes every entry any contributor counts
 * in a reload directory (samchon/ttsc#2146).
 *
 * Names narrow what a watcher looks at, so losing one would hide a selection
 * change from the contributor that named it.
 *
 * 1. Merge two contributors that name different entries of one directory, one of
 *    them through a link: the directory counts both, and each declared spelling
 *    keeps its own names.
 * 2. Add a contributor that names nothing: the directory counts whole, in either
 *    order.
 * 3. Parse published snapshots: names pass unchanged, and a path, an empty name or
 *    another type in place of a name is refused.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual merger and parser process authored snapshots, and their published members are compared whole.
 * @evidence contracts/testing.md#independent-expectations The expected names are the authored sets united by hand.
 * @evidence contracts/testing.md#distinguishing-cases Different names, an alias of the directory, a contributor without names before and after the others, and each malformed name are separate rows.
 * @evidence contracts/testing.md#execution-ownership In-process calls over one temporary directory with a junction; no native host starts.
 */
export function test_project_input_snapshots_unite_the_entries_of_one_reload_directory(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-project-input-entries-"),
  );
  const directory = path.join(root, "configs");
  const alias = path.join(root, "alias");
  fs.mkdirSync(directory);
  fs.symlinkSync(directory, alias, "junction");
  const snapshot = (
    location: string,
    names?: readonly string[],
  ): ITtscProjectInputSnapshot => ({
    files: [],
    globs: [],
    reloadDirectories: [location],
    ...(names === undefined
      ? {}
      : { reloadDirectoryEntries: { [location]: names } }),
    root,
  });

  const named = [snapshot(directory, ["b", "a"]), snapshot(alias, ["c", "a"])];
  const merged = mergeProjectInputSnapshots(root, named);
  assert.deepEqual(merged.reloadDirectories, [directory]);
  assert.deepEqual(merged.reloadDirectoryEntries, {
    [directory]: ["a", "b", "c"],
  });
  assert.deepEqual(merged.declared?.reloadDirectoryEntries, {
    [alias]: ["a", "c"],
    [directory]: ["a", "b"],
  });

  const whole = snapshot(directory);
  for (const order of [
    [whole, ...named],
    [...named, whole],
  ])
    assert.equal(
      mergeProjectInputSnapshots(root, order).reloadDirectoryEntries,
      undefined,
      "one contributor needs every entry",
    );

  const plugin = { name: "authored" } as ITtscLoadedNativePlugin;
  const parse = (entries: unknown): ITtscProjectInputSnapshot =>
    parseProjectInputSnapshot(
      JSON.stringify({ ...whole, reloadDirectoryEntries: entries }),
      plugin,
    );
  assert.deepEqual(parse({ [directory]: ["a"] }).reloadDirectoryEntries, {
    [directory]: ["a"],
  });
  assert.equal(parse(undefined).reloadDirectoryEntries, undefined);
  for (const malformed of [
    ["a"],
    { [directory]: "a" },
    { [directory]: [1] },
    { [directory]: [""] },
    { [directory]: [".."] },
    { [directory]: ["nested/a"] },
  ])
    assert.throws(
      () => parse(malformed),
      /authored returned an invalid snapshot/,
      JSON.stringify(malformed),
    );
}
