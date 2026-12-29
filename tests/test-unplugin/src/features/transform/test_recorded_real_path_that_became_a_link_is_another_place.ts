import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { createHostPathIdentityContext } from "../../../../../packages/unplugin/src/core/transform/filesystem/createHostPathIdentityContext";
import { sameHostInputRealpath } from "../../../../../packages/unplugin/src/core/transform/inputs/sameHostInputRealpath";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a recorded real path that a link replaced no longer equals the
 * link's target (samchon/ttsc#2342).
 *
 * The path identity context follows links. It resolved the recorded path to the
 * new target, which the input also resolves to, so a moved dependency passed as
 * unchanged whenever the context had not seen the path before the move. That
 * was every project reached through a link.
 *
 * 1. Record a file and its directory, and compare both spellings that name the
 *    same place: they are equal, and one spelling needs no filesystem call.
 * 2. Replace the directory by a link, then the file: each comparison with the
 *    present target is refused through a context that never saw the path.
 * 3. Put the original back, and expect the recorded path to hold again.
 *
 * @evidence contracts/testing.md#behavioral-verification Runs the production comparison over real files and directory links with the production identity context.
 * @evidence contracts/testing.md#independent-expectations Native realpath supplies the current target, and the authored moves fix whether it is the recorded place.
 * @evidence contracts/testing.md#distinguishing-cases A replaced directory, a replaced file, a restored one, other letter case and Unicode form, equal spelling and unresolved targets.
 * @evidence contracts/testing.md#execution-ownership A source unit over one temporary directory; no compiler, watcher or host starts.
 */
export function test_recorded_real_path_that_became_a_link_is_another_place(): void {
  const root = fs.realpathSync.native(TestProject.tmpdir("ttsc-real-path-"));
  const directory = path.join(root, "Caf\u00e9");
  const recorded = path.join(directory, "index.d.ts");
  const moved = path.join(root, "moved");
  fs.mkdirSync(directory);
  fs.writeFileSync(recorded, "export {};\n");
  let calls = 0;
  const counted = {
    ...DEFAULT_FILESYSTEM_OPERATIONS,
    lstat(file: string) {
      ++calls;
      return DEFAULT_FILESYSTEM_OPERATIONS.lstat(file);
    },
    realpath(file: string) {
      ++calls;
      return DEFAULT_FILESYSTEM_OPERATIONS.realpath(file);
    },
  };
  // Every comparison has a context of its own, as a path first seen has.
  const holds = (from: string | null | undefined, to: string | null) =>
    sameHostInputRealpath(
      from,
      to,
      createHostPathIdentityContext(counted),
      counted,
    );
  const current = () => fs.realpathSync.native(recorded);

  // 1. Spellings of one place.
  assert.equal(holds(recorded, current()), true, "unmoved");
  if (process.platform === "win32")
    assert.equal(
      holds(
        recorded[0]!.toLowerCase() + recorded.slice(1).replaceAll("\\", "/"),
        current(),
      ),
      true,
      "the compiler's separators and drive letter",
    );
  assert.equal(calls, 0, "one spelling needs no filesystem call");
  const ledger = new TestFailureLedger();
  for (const name of ["caf\u00e9", "Cafe\u0301"]) {
    ledger.row(`spelling ${JSON.stringify(name)}`, () => {
      const alias = path.join(root, name, "index.d.ts");
      assert.equal(
        holds(alias, current()),
        fs.existsSync(alias),
        "another spelling is equal where the filesystem says so",
      );
    });
  }
  ledger.throwIfFailed("alternate realpath spelling rows failed");
  assert.equal(holds(undefined, null), false, "nothing was recorded");
  assert.equal(holds(null, null), true, "neither resolves");
  assert.equal(holds(recorded, null), false, "the target is gone");

  // 2. A link at the recorded directory, then at the recorded file.
  const links = process.platform === "win32" ? "junction" : "dir";
  fs.renameSync(directory, moved);
  fs.symlinkSync(moved, directory, links);
  assert.notEqual(current(), recorded);
  assert.equal(holds(recorded, current()), false, "a replaced directory");
  fs.unlinkSync(directory);
  fs.renameSync(moved, directory);
  // Windows links a directory without a privilege, and not a file.
  const target = path.join(root, "target");
  fs.mkdirSync(target);
  fs.rmSync(recorded);
  fs.symlinkSync(target, recorded, links);
  assert.equal(holds(recorded, current()), false, "a replaced file");

  // 3. The original is the recorded place again.
  fs.unlinkSync(recorded);
  fs.writeFileSync(recorded, "export {};\n");
  assert.equal(holds(recorded, current()), true, "restored");
}
