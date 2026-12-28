import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { pluginInputAliasEntries } from "../../../../../packages/ttsc/src/plugin/internal/load/pluginInputAliasEntries";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies which links a plugin input passes and where its walk ends.
 *
 * A watch observes each link that leads to an input, because a retarget moves
 * the input without changing it. A walk that ends early must not name a place
 * it never reached.
 *
 * 1. Walk to a directory, to a file and to an absent name, with and without a link
 *    on the way.
 * 2. Name the parent of a linked directory, which is the parent of its target.
 * 3. Walk two links that name each other, and a name the system refuses.
 *
 * @evidence contracts/testing.md#behavioral-verification Asks the walk itself for its entries and for the directory it reached.
 * @evidence contracts/testing.md#independent-expectations The links and folders laid here determine each answer.
 * @evidence contracts/testing.md#distinguishing-cases A linked input stands against a direct one, a directory against a file and an absent name, and a finished walk against a cycle and a refused name.
 * @evidence contracts/testing.md#execution-ownership Every entry is below one temporary folder. No process starts.
 */
export function test_plugin_input_links_are_followed_component_by_component(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-links-"));
  const real = path.join(root, "deep", "real");
  const beside = path.join(root, "deep", "beside");
  const file = path.join(real, "index.ts");
  fs.mkdirSync(real, { recursive: true });
  fs.mkdirSync(beside);
  fs.writeFileSync(file, "");
  const link = (target: string, name: string): string => {
    const location = path.join(root, name);
    fs.symlinkSync(
      target,
      location,
      process.platform === "win32" ? "junction" : "dir",
    );
    return location;
  };
  const alias = link(real, "alias");
  const first = link(path.join(root, "second"), "first");
  const second = link(first, "second");
  const walk = (
    input: string,
    endpoint?: "all" | "linked",
  ): { directories: string[]; entries: string[] } => {
    const directories: string[] = [];
    const entries = pluginInputAliasEntries([input], {
      directory: (target) => directories.push(target),
      endpoint,
    });
    return { directories, entries };
  };

  for (const [name, input, entries, directories] of [
    ["a directory", real, [], [real]],
    ["a linked directory", alias, [alias], [real]],
    ["a file", file, [file], []],
    ["a linked file", path.join(alias, "index.ts"), [alias, file], []],
    [
      "an absent name",
      path.join(alias, "absent", "index.ts"),
      [alias, path.join(real, "absent")],
      [],
    ],
    // `path.join` would remove the link together with the component after it.
    [
      "the parent of a linked directory",
      [alias, "..", "beside"].join(path.sep),
      [alias],
      [beside],
    ],
    ["a cycle", path.join(first, "index.ts"), [first, second], []],
    ["a refused name", path.join(root, "refused\0name"), [], []],
  ] as [string, string, string[], string[]][]) {
    assert.deepEqual(walk(input), { directories, entries }, name);
    // Without a callback, the walk gives the same entries.
    assert.deepEqual(pluginInputAliasEntries([input]), entries, name);
  }
  assert.deepEqual(walk(file, "linked").entries, []);
  assert.deepEqual(walk(path.join(alias, "index.ts"), "linked").entries, [
    alias,
    file,
  ]);
}
