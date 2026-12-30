import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { OwnedTempDirectory } from "../../../../../packages/ttsc/src/internal/OwnedTempDirectory";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the release of a private folder never fails the work that used it
 * (samchon/ttsc#3981).
 *
 * `ttsx` compiles a module in a private folder, reads the result and removes
 * the folder in a `finally` block. A virus scanner that holds a file there
 * refuses the removal on Windows, and that error took the place of the module.
 *
 * 1. Release a folder that can be removed: it is gone.
 * 2. Release one whose removal the system refuses, behind a result: the result
 *    comes back, and the folder stays.
 * 3. Release it behind an error: the same error arrives.
 *
 * @evidence contracts/testing.md#behavioral-verification The production allocator and release run on real folders, and the system itself refuses the removal.
 * @evidence contracts/testing.md#independent-expectations The case authors the result and the error, and a plain removal of the same folder shows the refusal.
 * @evidence contracts/testing.md#distinguishing-cases The two folders differ only in one closed subfolder. A result and an error stand behind the same refusal.
 * @evidence contracts/testing.md#execution-ownership The case owns its folders, opens the closed one again and starts nothing. Windows ignores the mode, so the case skips there, and root passes it.
 */
export function test_ownedtempdirectory_leaves_what_the_system_will_not_remove():
  | false
  | void {
  if (process.platform === "win32") return false;
  if (process.getuid?.() === 0) return;
  const parent = TestProject.physicalPath(TestProject.tmpdir("ttsc-release-"));
  const create = (): string => {
    const directory = OwnedTempDirectory.create("ttsx-orphan-", parent);
    fs.mkdirSync(path.join(directory, "out"));
    fs.writeFileSync(path.join(directory, "out", "main.js"), "1;\n");
    return directory;
  };

  // 1.
  const free = create();
  OwnedTempDirectory.release(free);
  assert.equal(fs.existsSync(free), false);

  const held = create();
  const closed = path.join(held, "out");
  fs.chmodSync(closed, 0o500);
  try {
    assert.throws(() => fs.rmSync(held, { force: true, recursive: true }));
    const compile = (work: () => string): string => {
      try {
        return work();
      } finally {
        OwnedTempDirectory.release(held);
      }
    };
    // 2.
    const result = compile(() => "compiled");
    assert.equal(result, "compiled");
    assert.equal(fs.existsSync(path.join(closed, "main.js")), true);
    // 3.
    const failure = new Error("the compiler failed");
    assert.throws(
      () =>
        compile(() => {
          throw failure;
        }),
      (error) => error === failure,
    );
  } finally {
    fs.chmodSync(closed, 0o700);
  }
}
