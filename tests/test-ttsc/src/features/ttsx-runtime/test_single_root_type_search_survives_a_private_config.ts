import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SingleRootConfigPlacement } from "../../../../../packages/ttsc/src/launcher/internal/SingleRootConfigPlacement";
import { SingleRootTypeSearch } from "../../../../../packages/ttsc/src/launcher/internal/SingleRootTypeSearch";
import { SourceBuildCacheLayout } from "../../../../../packages/ttsc/src/plugin/internal/source/SourceBuildCacheLayout";
import { isPathWithin } from "../../../../../packages/ttsc/src/plugin/internal/source/isPathWithin";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a single-root config placed away from its owning config finds the
 * same dependencies in the same order.
 *
 * The compiler finds `@types` and named packages by walking up from the config.
 * A config in a cache or temp directory with other dependencies above it type
 * checks an entry against types the project does not have.
 *
 * 1. Accept a cache directory below the owner, and refuse one outside it, one with
 *    dependencies in between and one behind a linked cache.
 * 2. Mirror a workspace member's search in a private directory: the same
 *    dependency directories follow in the same order.
 * 3. Allocate the private directory in the run, and elsewhere once the run has
 *    dependencies of its own.
 * 4. On POSIX, mirror an installation whose real name is not UTF-8.
 *
 * @evidence contracts/testing.md#behavioral-verification The production placement decides over real directories and links; a walk up from each config reads the dependency directories it finds.
 * @evidence contracts/testing.md#independent-expectations The expected search is the owner's own walk, made by the test from TypeScript's documented node_modules lookup.
 * @evidence contracts/testing.md#distinguishing-cases A plain cache, an outside cache, an installation in between, a linked cache, a member with an intermediate installation, a run with foreign dependencies, a search without owners and a byte name are separate.
 * @evidence contracts/testing.md#execution-ownership This source unit owns one temporary tree, removes the directories it allocated elsewhere and starts no process.
 */
export function test_single_root_type_search_survives_a_private_config(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsx-type-search-"),
  );
  const directory = (...names: string[]): string => {
    const made = path.join(root, ...names);
    fs.mkdirSync(made, { recursive: true });
    return made;
  };
  const link = (target: string | Buffer, file: string): void =>
    fs.symlinkSync(
      target,
      file,
      process.platform === "win32" ? "junction" : "dir",
    );
  /** The dependency directories a compiler meets from `from`, nearest first. */
  const search = (from: string): string[] => {
    const found: string[] = [];
    for (let current = from; ; current = path.dirname(current)) {
      const modules = path.join(current, "node_modules");
      if (fs.existsSync(modules)) found.push(fs.realpathSync.native(modules));
      if (path.dirname(current) === current) return found;
    }
  };

  // 1. Places below the owning config.
  const owner = directory("owner");
  const cache = directory("owner", "node_modules", ".cache", "ttsc");
  assert.equal(SingleRootConfigPlacement.checkedDirectory(owner), cache);
  assert.equal(SingleRootTypeSearch.preserves(cache, owner), true);
  assert.equal(
    SingleRootTypeSearch.preserves(directory("other"), owner),
    false,
  );
  directory("owner", "node_modules", ".cache", "ttsc", "node_modules");
  assert.equal(SingleRootTypeSearch.preserves(cache, owner), false);
  const linked = directory("linked");
  directory("linked", "node_modules");
  link(directory("foreign-cache"), path.join(linked, "node_modules", ".cache"));
  assert.throws(
    () => SingleRootConfigPlacement.checkedDirectory(linked),
    (error) => SourceBuildCacheLayout.refusesDefaultPath(error),
    "a linked cache sends the config to private storage",
  );

  // 2. A member whose types lie at an intermediate ancestor.
  const member = directory("workspace", "apps", "member");
  const apps = directory("workspace", "apps", "node_modules");
  directory("workspace", "node_modules", "outer");
  directory("workspace", "apps", "node_modules", "named");
  const owners = SingleRootTypeSearch.ancestors(member);
  assert.equal(owners[0], path.parse(member).root);
  assert.equal(owners.at(-1), member);
  const expected = search(member);
  assert.deepEqual(expected.slice(0, 2), [
    apps,
    path.join(root, "workspace", "node_modules"),
  ]);
  /** The mirror's search, without what its own parents share with the owner. */
  const mirrored = (parent: string): string[] =>
    search(SingleRootTypeSearch.mirror(owners, parent)).slice(
      0,
      expected.length,
    );
  const run = directory("run");
  const allocate = (from: string, known: readonly string[] | undefined) =>
    SingleRootTypeSearch.allocate(from, member, member, known);
  const local = allocate(run, owners);
  assert.equal(path.dirname(local), run);
  assert.deepEqual(mirrored(local), expected);
  // The owner already searches what lies above this run.
  const inside = directory("workspace", "run");
  assert.equal(path.dirname(allocate(inside, owners)), inside);

  // 3. A run whose own dependencies the owner does not search.
  const foreign = directory("foreign-run");
  directory("foreign-run", "node_modules", "foreign");
  const elsewhere = allocate(foreign, owners);
  try {
    assert.equal(isPathWithin(elsewhere, foreign), false);
    assert.deepEqual(mirrored(elsewhere), expected);
  } finally {
    fs.rmSync(elsewhere, { recursive: true });
  }
  assert.equal(path.dirname(allocate(foreign, undefined)), foreign);

  // 4. The link keeps the readable alias of a byte-named installation.
  if (process.platform === "win32") return;
  const bytes = Buffer.concat([Buffer.from(`${apps}-`), Buffer.from([0xff])]);
  try {
    fs.renameSync(apps, bytes);
  } catch (error) {
    // This volume refuses names that are not UTF-8.
    if ((error as NodeJS.ErrnoException).code === "EILSEQ") return;
    throw error;
  }
  link(bytes, apps);
  fs.mkdirSync(path.join(bytes.toString(), "twin"), { recursive: true });
  const raw = SingleRootTypeSearch.mirror(owners, allocate(run, owners));
  const nearest = path.join(path.dirname(raw), "node_modules");
  assert.equal(fs.readlinkSync(nearest), apps);
  assert.deepEqual(fs.readdirSync(nearest), ["named"]);
}
