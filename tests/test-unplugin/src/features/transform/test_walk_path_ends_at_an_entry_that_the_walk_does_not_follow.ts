import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import { isProjectWalkPath } from "../../../../../packages/unplugin/src/core/transform/project/isProjectWalkPath";
import { reportsProgramMembership } from "../../../../../packages/unplugin/src/core/transform/project/reportsProgramMembership";
import { walkProjectInputs } from "../../../../../packages/unplugin/src/core/transform/project/walkProjectInputs";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a path counts as walked only when every entry on it is one that the
 * walk enters or reads.
 *
 * An input that is wrongly counted as walked is left out of the other snapshot
 * too, and an edit of it is then never seen.
 *
 * 1. Ask for a module, an absent one, a directory with a module's name, a path
 *    below a file, and a module behind a linked directory.
 * 2. Compare each answer with the files that the walk really returned.
 * 3. Report a new directory inside, outside and below an excluded part.
 *
 * @evidence contracts/testing.md#behavioral-verification isProjectWalkPath and reportsProgramMembership answer for a real project next to walkProjectInputs.
 * @evidence contracts/testing.md#independent-expectations The walk of the same project lists the files, so its list decides the first answer. The tsconfig names the included and the excluded directories.
 * @evidence contracts/testing.md#distinguishing-cases Every name ends in the extension of a module, so only the kind of an entry on the path can decide.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project. A directory link needs a privilege on Windows, so the file operations describe one.
 */
export function test_walk_path_ends_at_an_entry_that_the_walk_does_not_follow(): void {
  const ledger = new TestFailureLedger();
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "tsconfig.json": '{"include":["src"],"exclude":["src/dist"]}',
      "docs/guide.ts": "export {};\n",
      "src/main.ts": "export {};\n",
      "src/folder.ts/note.txt": "unit\n",
      "src/linked/other.ts": "export {};\n",
      "src/nested/deep.ts": "export {};\n",
      "src/dist/out/built.ts": "export {};\n",
    }),
  );
  const at = (name: string): string => path.join(root, ...name.split("/"));
  const linked = at("src/linked");
  const filesystem = transformFilesystem(
    createTtscTransformCache({
      lstat: (file) => {
        const stats = fs.lstatSync(file, { bigint: true });
        if (file === linked) {
          stats.isSymbolicLink = () => true;
          stats.isDirectory = () => false;
        }
        return stats;
      },
      readdir: (directory) =>
        fs.readdirSync(directory, { withFileTypes: true }).map((entry) => {
          if (path.join(directory, entry.name) === linked) {
            entry.isSymbolicLink = () => true;
            entry.isDirectory = () => false;
          }
          return entry;
        }),
    }),
  );
  const policy = readProjectMembershipPolicy(at("tsconfig.json"));
  const { files } = walkProjectInputs(root, filesystem, policy);
  assert.deepEqual(files, [at("src/main.ts"), at("src/nested/deep.ts")]);
  for (const name of [
    "src/main.ts",
    "src/nested/deep.ts",
    "src/absent.ts",
    "src/folder.ts",
    "src/main.ts/below.ts",
    "src/linked/other.ts",
    "src/dist/out/built.ts",
    "docs/guide.ts",
  ])
    ledger.row(name, () =>
      assert.equal(
        isProjectWalkPath(root, at(name), undefined, filesystem, policy),
        files.includes(at(name)),
      ),
    );
  for (const [name, expected] of [
    ["src/nested", true],
    ["src/dist/out", false],
    ["docs", false],
  ] as const)
    ledger.row(`a new directory ${name}`, () =>
      assert.equal(
        reportsProgramMembership(
          root,
          at(name),
          path.basename(name),
          policy,
          filesystem,
        ),
        expected,
      ),
    );
  ledger.throwIfFailed("a path was counted as walked wrongly");
}
