import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { readProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import { DirectoryReadings } from "../../../../../packages/ttsc/src/launcher/internal/watch/DirectoryReadings";
import { IncludedDirectories } from "../../../../../packages/ttsc/src/launcher/internal/watch/IncludedDirectories";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that shared parents keep each project's include rules (#3575).
 *
 * 1. Register two projects in both orders and add directories after discovery.
 * 2. Give a shared child and a child of only one project new descendants.
 * 3. Require each eligible directory once and exhaust the registration.
 *
 * @evidence contracts/testing.md#behavioral-verification The real config reader and registration walk inspect new directories between calls to next.
 * @evidence contracts/testing.md#independent-expectations Both projects accept shared. Only the second accepts late and it excludes hidden underneath.
 * @evidence contracts/testing.md#distinguishing-cases Keeping the first rule loses a sibling. Combining every rule at every depth admits hidden through the project that excluded its parent.
 * @evidence contracts/testing.md#execution-ownership Each order owns a temporary tree. This synchronous unit starts no compiler or watcher.
 */
export function test_watch_topology_settles_overlapping_includes(): void {
  for (const reverse of [false, true]) {
    const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-overlap-"));
    const src = path.join(root, "src");
    const at = (name: string) => path.join(src, name);
    fs.mkdirSync(src);
    const project = (name: string, ...exclude: string[]) => {
      const tsconfig = path.join(root, name + ".json");
      fs.writeFileSync(
        tsconfig,
        JSON.stringify({
          include: ["src"],
          exclude: ["src/never", ...exclude],
        }),
      );
      return readProjectConfig({ cwd: root, tsconfig });
    };
    const first = project("first", "src/late", "src/shared/right");
    const second = project("second", "src/late/hidden", "src/shared/left");
    const readings = new DirectoryReadings();
    const roots = new IncludedDirectories(
      reverse ? [second, first] : [first, second],
      () => false,
      readings,
    );
    const next = () =>
      roots
        .next(readings)
        .map(({ directory }) => directory)
        .sort();
    assert.deepEqual(next(), [src]);
    for (const name of ["late", "never", "shared"]) fs.mkdirSync(at(name));
    assert.deepEqual(
      next(),
      [at("late"), at("shared")],
      "registration lost an include from the second project",
    );
    const added = ["late/hidden", "late/ok", "shared/left", "shared/right"];
    for (const name of added) fs.mkdirSync(at(name));
    assert.deepEqual(next(), [
      at("late/ok"),
      at("shared/left"),
      at("shared/right"),
    ]);
    assert.deepEqual(next(), []);
    assert.equal(roots["walked"].size, 0);
  }
}
