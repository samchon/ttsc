import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { createTransformScratchDirectory } from "../../../../../packages/unplugin/src/core/transform/tsconfig/createTransformScratchDirectory";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the scratch of a compile is created only below a temporary folder
 * that lies outside this project and every other one.
 *
 * A scratch inside a project is an edit for that project's watch, and the
 * configs above it apply to the generated one.
 *
 * What belongs to a project is judged by the folder's address alone, as the
 * launcher judges it. A second rule here also refused what merely stood below a
 * repository by name, and the temporary folder of an account whose home folder
 * is a repository (samchon/ttsc#4024).
 *
 * 1. Offer a temporary folder inside the project, inside its repository, inside
 *    another project and outside all, each by its own name and through a link,
 *    and a good one after it.
 * 2. Move the created folder into the project, and into its repository, before its
 *    address is checked.
 * 3. Assert where the scratch lies, that it is empty and has its physical name,
 *    and that no refused folder holds anything.
 *
 * @evidence contracts/testing.md#behavioral-verification createTransformScratchDirectory allocates on the real disk, and each folder it created is recorded.
 * @evidence contracts/testing.md#independent-expectations The test placed every folder and link, so it knows which ones lie inside a project. Node tells the physical addresses.
 * @evidence contracts/testing.md#distinguishing-cases A direct against a linked folder, this project against its repository and another one, a link that leads out of the project against one that leads out of the repository alone, and a folder that moves after its creation.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. The candidates are an argument, so the system's own temporary folder is not changed, and each scratch is removed.
 */
export function test_the_scratch_of_a_compile_lies_outside_every_project(): void {
  const folder = (name: string): string =>
    TestProject.physicalPath(TestProject.tmpdir(`ttsc-scratch-${name}-`));
  const repository = folder("repository");
  const project = path.join(repository, "project");
  const other = folder("other-project");
  const outside = folder("outside");
  const last = folder("last");
  const links = folder("links");
  TestProject.writeFiles(other, { "package.json": '{"private":true}' });
  const inside = path.join(project, "temp");
  const beside = path.join(repository, "temp");
  const foreign = path.join(other, "temp");
  for (const directory of [
    path.join(repository, ".git"),
    inside,
    beside,
    foreign,
  ])
    fs.mkdirSync(directory, { recursive: true });
  const link = (target: string, location: string): string => {
    fs.symlinkSync(
      target,
      location,
      process.platform === "win32" ? "junction" : "dir",
    );
    assert.equal(fs.realpathSync.native(location), target);
    return location;
  };
  const ledger = new TestFailureLedger();
  const rows: [
    name: string,
    candidate: string,
    parents: readonly string[],
    movedTo?: string,
  ][] = [
    ["inside", inside, [last]],
    ["a link to inside", link(inside, path.join(links, "inside")), [last]],
    [
      "a link inside that leads out",
      link(outside, path.join(project, "out")),
      [last],
    ],
    [
      "a link to outside",
      link(outside, path.join(links, "outside")),
      [outside],
    ],
    ["moved into the project", outside, [outside, last], inside],
    ["the repository", beside, [last]],
    [
      "a link in the repository that leads out",
      link(outside, path.join(repository, "out")),
      [outside],
    ],
    ["moved into the repository", outside, [outside, last], beside],
    ["another project", foreign, [last]],
    [
      "a link to another project",
      link(foreign, path.join(links, "foreign")),
      [last],
    ],
  ];
  for (const [name, candidate, parents, movedTo] of rows)
    ledger.row(name, () => {
      const created: string[] = [];
      const scratch = createTransformScratchDirectory(
        project,
        {
          ...DEFAULT_FILESYSTEM_OPERATIONS,
          realpath: (location) => {
            if (location === project) return location;
            created.push(location);
            if (movedTo === undefined || path.dirname(location) !== outside)
              return fs.realpathSync.native(location);
            const moved = path.join(movedTo, "moved");
            fs.renameSync(location, moved);
            return moved;
          },
        },
        [candidate, last],
      );
      try {
        assert.deepEqual(
          created.map((location) => path.dirname(location)),
          parents,
          "nothing is created in a refused folder",
        );
        assert.equal(path.dirname(scratch), parents.at(-1));
        assert.equal(fs.realpathSync.native(scratch), scratch);
        assert.deepEqual(fs.readdirSync(scratch), [], "it is new and empty");
        assert.deepEqual(fs.readdirSync(inside), [], "the project is clean");
        assert.deepEqual(fs.readdirSync(beside), [], "so is its repository");
        assert.deepEqual(fs.readdirSync(foreign), [], "so is the other one");
      } finally {
        fs.rmdirSync(scratch);
      }
    });
  ledger.throwIfFailed("the place of a scratch folder");
}
