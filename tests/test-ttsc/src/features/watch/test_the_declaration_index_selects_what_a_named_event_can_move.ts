import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ProjectInputDeclarationIndex } from "../../../../../packages/ttsc/src/launcher/internal/watch/ProjectInputDeclarationIndex";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the index of declared inputs selects every declaration an event can
 * have moved, and asks the system only about directories beside it (#2148).
 *
 * 1. Name a declared file, another letter case of it, a new entry, and a name
 *    below a reload directory that was there or was not.
 * 2. Report the content and then the rename of a directory. Read which directories
 *    were asked for.
 * 3. Create a missing directory above a declaration, and move another away.
 * 4. Replace a directory between two indexes, with and without the former one.
 * 5. Name a link and a name whose letters fold differently per filesystem.
 *
 * @evidence contracts/testing.md#behavioral-verification The index answers for real files and directories. The supplied metadata reader forwards to the system and records each path.
 * @evidence contracts/testing.md#independent-expectations Each event says which entry changed, so the declarations at, below or directly around that entry are listed by hand. A directory elsewhere may not be asked for.
 * @evidence contracts/testing.md#distinguishing-cases Content and rename of one directory differ in what lies deeper. A directory that was created, moved, replaced or untouched differs in its owner alone. The second report of the same creation has nothing left to tell.
 * @evidence contracts/testing.md#execution-ownership This unit owns the index and its temporary folder. The units of the topology own the comparison of what was selected.
 */
export function test_the_declaration_index_selects_what_a_named_event_can_move(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-declaration-index-"),
  );
  const at = (...names: string[]): string => path.join(root, ...names);
  TestProject.writeFiles(root, {
    "a/tsconfig.json": "{}",
    "a/plugin.cjs": "",
    "a/plugins/one.cjs": "",
    "b/other.json": "{}",
    "elsewhere/other.json": "{}",
  });
  const declare = (
    kind: ProjectInputDeclarationIndex.Declaration["kind"],
    ...names: string[]
  ): ProjectInputDeclarationIndex.Declaration => ({ kind, path: at(...names) });
  const config = declare("file", "a", "tsconfig.json");
  const plugin = declare("reload", "a", "plugin.cjs");
  const plugins = declare("reload-directory", "a", "plugins");
  const absent = declare("reload-directory", "a", "absent", "deep");
  const other = declare("file", "b", "other.json");
  const declarations = [config, plugin, plugins, absent, other];

  const asked: string[] = [];
  const stat = (location: string): fs.BigIntStats | undefined => {
    asked.push(location);
    return fs.statSync(location, { bigint: true, throwIfNoEntry: false });
  };
  const index = new ProjectInputDeclarationIndex(declarations, stat);
  const expect = (
    changed: string,
    content: boolean,
    expected: readonly ProjectInputDeclarationIndex.Declaration[],
    { present = true, by = index, reads = [] as readonly string[] } = {},
  ): void => {
    asked.length = 0;
    const selected = by.select(changed, content, () => present);
    assert.ok(selected, changed);
    const paths = (
      from: Iterable<ProjectInputDeclarationIndex.Declaration>,
    ): string[] => [...from].map((declaration) => declaration.path).sort();
    assert.deepEqual(paths(selected), paths(expected), changed);
    assert.deepEqual([...new Set(asked)].sort(), [...reads].sort(), changed);
  };

  // A file that is named costs no look at any directory.
  expect(config.path, true, [config]);
  expect(at("A", "TSCONFIG.json"), true, [config]);
  expect(at("a", "new.ts"), false, []);
  expect(at("a", "plugins", "two.cjs"), false, [plugins]);
  expect(at("a", "plugins", "deeper", "two.cjs"), false, []);
  expect(at("a", "plugins", "deeper", "two.cjs"), false, [plugins], {
    present: false,
  });

  // The content of a directory is its entries, and a rename is all below it.
  expect(plugins.path, true, [plugins]);
  const beside = [at("a"), at("a", "absent")];
  expect(at("a"), true, [config, plugin, plugins], { reads: beside });
  expect(at("a"), false, [config, plugin, plugins, absent], {
    reads: [...beside, at("b")],
  });
  expect(root, true, [], { reads: [root, at("a"), at("b")] });

  // An event of the parent brings what a created directory now holds, once.
  fs.mkdirSync(at("a", "absent"));
  expect(at("a"), true, [config, plugin, plugins, absent], { reads: beside });
  expect(at("a"), true, [config, plugin, plugins], { reads: beside });

  // A directory that left can be told by the name it took.
  fs.renameSync(at("b"), at("moved"));
  expect(at("moved"), false, [other], { reads: [at("a"), at("b")] });

  // A later index knows the owner its former one saw.
  fs.renameSync(at("moved"), at("b"));
  expect(root, true, [other], { reads: [root, at("a"), at("b")] });
  fs.renameSync(at("b"), at("moved"));
  fs.renameSync(at("elsewhere"), at("b"));
  const unaware = new ProjectInputDeclarationIndex(declarations, stat);
  const reads = [root, at("a"), at("b")];
  expect(root, true, [], { by: unaware, reads });
  const next = new ProjectInputDeclarationIndex(declarations, stat, index);
  expect(root, true, [other], { by: next, reads });

  // One declaration can stand under a second path.
  next.add(other, at("alias", "other.json"));
  expect(at("alias", "other.json"), true, [other], { by: next });

  assert.equal(next.declares(config.path), true);
  assert.equal(next.declares(at("A", "tsconfig.JSON")), true);
  assert.equal(next.declares(at("a")), false);
  assert.equal(next.declares(at("a", "é.json")), false);

  // A link and a letter without one lower case do not tell what moved.
  fs.symlinkSync(at("a"), at("link"), "junction");
  assert.equal(
    next.select(at("link"), false, () => true),
    undefined,
  );
  assert.equal(
    next.select(at("a", "é.json"), true, () => true),
    undefined,
  );

  // Such a declaration is part of every answer.
  const accented = declare("file", "b", "é.json");
  next.add(accented, accented.path);
  assert.equal(next.declares(at("a", "ü.json")), true);
  expect(at("a", "new.ts"), false, [accented], { by: next });
}
