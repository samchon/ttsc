import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { createTransformScratchDirectory } from "../../../../../packages/unplugin/src/core/transform/tsconfig/createTransformScratchDirectory";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the scratch directory of a compile goes to the first temporary root
 * that can hold it, and that the reason survives when none can.
 *
 * One unusable root must not stop a transform while another one works. A caller
 * that only learned "no directory" could not repair a refused root.
 *
 * 1. Give a project whose installation cannot hold a private directory two
 *    temporary roots.
 * 2. Refuse the first root, by its location and by a permission, and require
 *    scratch in the second one and nothing left behind in the first.
 * 3. Refuse every root and require its own error. Offer none and require the
 *    general one.
 *
 * @evidence contracts/testing.md#behavioral-verification The production allocator chooses among real directories that the unit supplies.
 * @evidence contracts/testing.md#independent-expectations The unit decides which root is unusable, so the parent of the result and the error identity follow from the setup.
 * @evidence contracts/testing.md#distinguishing-cases A refused location, a refused creation, only refused roots and no root at all each have their own outcome.
 * @evidence contracts/testing.md#execution-ownership One in-process unit on temporary directories. It removes the scratch that it created and starts no compiler.
 */
export function test_scratch_directory_skips_a_temporary_root_it_cannot_use(): void {
  const ledger = new TestFailureLedger();
  const setup = () => {
    const root = TestProject.physicalPath(
      TestProject.createProject({
        "project/tsconfig.json": "{}",
        "project/node_modules/.cache": "a file, so no directory fits here\n",
        "first/kept.txt": "",
        "second/kept.txt": "",
      }),
    );
    return {
      project: path.join(root, "project"),
      first: path.join(root, "first"),
      second: path.join(root, "second"),
    };
  };
  const refusal = new Error("the location of the scratch is unknown");
  const refusing = (roots: readonly string[]) => ({
    ...DEFAULT_FILESYSTEM_OPERATIONS,
    realpath: (file: string): string => {
      if (roots.includes(path.dirname(file))) throw refusal;
      return DEFAULT_FILESYSTEM_OPERATIONS.realpath(file);
    },
  });

  ledger.row("a root whose scratch cannot be located", () => {
    const { project, first, second } = setup();
    const scratch = createTransformScratchDirectory(
      project,
      refusing([first]),
      [first, second],
    );
    assert.equal(path.dirname(scratch), second);
    assert.deepEqual(fs.readdirSync(first), ["kept.txt"]);
    fs.rmdirSync(scratch);
  });
  ledger.row("a root that refuses a directory", () => {
    // Windows ignores the mode of a directory, and no mode stops root.
    if (process.platform === "win32" || process.getuid?.() === 0) return;
    const { project, first, second } = setup();
    fs.chmodSync(first, 0o500);
    try {
      const scratch = createTransformScratchDirectory(project, undefined, [
        first,
        second,
      ]);
      assert.equal(path.dirname(scratch), second);
      fs.rmdirSync(scratch);
      assert.throws(
        () => createTransformScratchDirectory(project, undefined, [first]),
        { code: "EACCES" },
      );
    } finally {
      fs.chmodSync(first, 0o700);
    }
  });
  ledger.row("only roots that are refused", () => {
    const { project, first, second } = setup();
    assert.throws(
      () =>
        createTransformScratchDirectory(project, refusing([first, second]), [
          first,
          second,
        ]),
      (error) => error === refusal,
    );
    for (const root of [first, second])
      assert.deepEqual(fs.readdirSync(root), ["kept.txt"]);
  });
  ledger.row("no root", () => {
    const { project } = setup();
    assert.throws(
      () => createTransformScratchDirectory(project, undefined, []),
      { message: "ttsc: no temporary directory exists outside the project" },
    );
  });
  ledger.throwIfFailed("a scratch directory went to the wrong root");
}
