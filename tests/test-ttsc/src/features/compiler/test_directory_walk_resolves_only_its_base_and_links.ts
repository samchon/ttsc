import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { nativeCompilerInputFilesystem } from "../../../../../packages/ttsc/src/compiler/internal/input/nativeCompilerInputFilesystem";
import { walkCompilerDirectories } from "../../../../../packages/ttsc/src/compiler/internal/input/walkCompilerDirectories";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the walk of a project's directories tells each one's physical path
 * while it resolves only what a link can lead elsewhere.
 *
 * The first report of a watch walks every included directory. A path resolved
 * for each of them asked the system for what the listing had told already.
 *
 * 1. Lay out nested directories, one link to a directory outside with a child of
 *    its own, and one link back to the base, and start from a link to the
 *    base.
 * 2. Walk them: each directory has the path the system resolves it to, and the
 *    link back ends its branch.
 * 3. Only the base and the two links were resolved, each once.
 *
 * @evidence contracts/testing.md#behavioral-verification The production walk visits real directories and links; its answers and its own resolutions are observed.
 * @evidence contracts/testing.md#independent-expectations Node's native realpath of each directory is the oracle, and the resolved paths follow from the authored layout.
 * @evidence contracts/testing.md#distinguishing-cases A nested directory, one below a link and a returning link separate a resolution too many from a wrong physical path.
 * @evidence contracts/testing.md#execution-ownership In-process over one test-owned folder; nothing is started or replaced.
 */
export function test_directory_walk_resolves_only_its_base_and_links(): void {
  // 1.
  const root = TestProject.tmpdir("ttsc-directory-walk-");
  const at = (...names: string[]): string => path.join(root, ...names);
  fs.mkdirSync(at("project", "src", "deep", "deeper"), { recursive: true });
  fs.mkdirSync(at("outside", "inner"), { recursive: true });
  const base = at("base");
  fs.symlinkSync(at("project"), base, "junction");
  fs.symlinkSync(at("outside"), at("project", "src", "linked"), "junction");
  fs.symlinkSync(at("project"), at("project", "src", "back"), "junction");

  // 2.
  const resolved: string[] = [];
  const steps = [
    ...walkCompilerDirectories(base, () => true, {
      ...nativeCompilerInputFilesystem,
      realpath: ((location: fs.PathLike) => {
        resolved.push(String(location));
        return fs.realpathSync.native(location);
      }) as typeof nativeCompilerInputFilesystem.realpath,
    }),
  ];
  const expected = [
    "",
    "src",
    "src/back",
    "src/deep",
    "src/deep/deeper",
    "src/linked",
    "src/linked/inner",
  ].map((name) => path.join(base, name));
  assert.deepEqual(
    steps
      .map(({ directory, physical, returns }) => ({
        directory,
        physical,
        returns,
      }))
      .sort((a, b) => (a.directory < b.directory ? -1 : 1)),
    expected.map((directory) => ({
      directory,
      physical: fs.realpathSync.native(directory),
      returns: directory === path.join(base, "src", "back"),
    })),
  );

  // 3.
  assert.deepEqual(resolved.sort(), [
    base,
    path.join(base, "src", "back"),
    path.join(base, "src", "linked"),
  ]);
}
