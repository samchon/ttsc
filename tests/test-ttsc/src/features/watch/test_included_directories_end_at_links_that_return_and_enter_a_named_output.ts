import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { readProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import { DirectoryReadings } from "../../../../../packages/ttsc/src/launcher/internal/watch/DirectoryReadings";
import { IncludedDirectories } from "../../../../../packages/ttsc/src/launcher/internal/watch/IncludedDirectories";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies which directories a watch opens for the `include` patterns of a tree
 * with a link back to itself, an output and a folder that looks like a file.
 *
 * A directory that is left out announces no new source. One that is opened
 * through a link back to its parent, or below an output, wakes the watch for
 * files that no build reads anew.
 *
 * 1. Let two projects include a folder that holds a link to its own parent.
 * 2. Include an output by its name, and the folder above it.
 * 3. Include a folder whose name has an extension, alone and beside a pattern for
 *    all of it in both orders. Add a directory after the first answer.
 *
 * @evidence contracts/testing.md#behavioral-verification The real config reader and the real walk run over real directories, and the case reads the directories the walk returns.
 * @evidence contracts/testing.md#independent-expectations TypeScript takes every file below an included folder. It reads a last name with an extension as a file, so nothing below such a folder is included by it. The physical place of the link is a folder that is already named.
 * @evidence contracts/testing.md#distinguishing-cases The link repeats a folder that is listed once. The same output is entered when a pattern names it and passed over when a pattern reaches it. The late directory belongs to one of the two patterns alone, and to nobody without that one.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary tree. This synchronous unit starts no compiler or watcher.
 */
export function test_included_directories_end_at_links_that_return_and_enter_a_named_output(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-included-"));
  const at = (name: string): string => path.join(root, ...name.split("/"));
  let configs = 0;
  /** Walk one project for each list of patterns. */
  const walk = (
    lists: readonly string[][],
    passesOver: (directory: string) => boolean = () => false,
  ): (() => string[]) => {
    const readings = new DirectoryReadings();
    const included = new IncludedDirectories(
      lists.map((include) => {
        const tsconfig = at(`tsconfig.${++configs}.json`);
        fs.writeFileSync(tsconfig, JSON.stringify({ include }));
        return readProjectConfig({ cwd: root, tsconfig });
      }),
      passesOver,
      readings,
    );
    return () =>
      included
        .next(readings)
        .map(({ directory }) => directory)
        .sort();
  };

  // 1. The link is watched where it leads.
  fs.mkdirSync(at("src/inner"), { recursive: true });
  fs.symlinkSync(at("src"), at("src/inner/up"), "junction");
  const linked = walk([["src"], ["src"]]);
  assert.deepEqual(linked(), [at("src"), at("src/inner")]);
  assert.deepEqual(linked(), []);

  // 2. Only a pattern that names the output asks for it.
  fs.mkdirSync(at("lib/dist/deep"), { recursive: true });
  const output = (directory: string): boolean =>
    directory === at("lib/dist") ||
    directory.startsWith(at("lib/dist") + path.sep);
  assert.deepEqual(walk([["lib"]], output)(), [at("lib")]);
  assert.deepEqual(walk([["lib/dist"]], output)(), [
    at("lib/dist"),
    at("lib/dist/deep"),
  ]);

  // 3. The name of a file takes nothing from the pattern beside it.
  for (const name of ["first.v1", "second.v1"]) {
    fs.mkdirSync(at(name));
    const lists = [[name], [`${name}/**/*`]];
    const next = walk(name === "first.v1" ? lists : lists.reverse());
    assert.deepEqual(next(), [at(name)]);
    fs.mkdirSync(at(`${name}/late`));
    assert.deepEqual(next(), [at(`${name}/late`)]);
    assert.deepEqual(next(), []);
  }
  fs.mkdirSync(at("alone.v1"));
  const alone = walk([["alone.v1"]]);
  assert.deepEqual(alone(), [at("alone.v1")]);
  fs.mkdirSync(at("alone.v1/late"));
  assert.deepEqual(alone(), []);
}
