import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeTrash } from "../../../../../packages/ttsc/src/internal/RuntimeTrash";
import { AuthoredLauncherProject } from "../../internal/AuthoredLauncherProject";
import { AuthoredLauncherSystem } from "../../internal/AuthoredLauncherSystem";

/**
 * Verifies ttsx brings an overfull trash to its limit when its program ends by
 * itself, and waits for nothing when the program was ended.
 *
 * A short program leaves no time to delete what earlier runs retired, so the
 * trash grew with each run (samchon/ttsc#2863). A user who ends a program must
 * not wait for that work.
 *
 * 1. Run a program once, which selects the place of the trash.
 * 2. Overfill the trash, and run a program that ends at once.
 * 3. Overfill it again behind a tree that takes long to delete, and end the
 *    program by a signal.
 *
 * @evidence contracts/testing.md#behavioral-verification The production launcher runs over real files, and the trash is listed after each run.
 * @evidence contracts/testing.md#independent-expectations The launcher adds its own run after it brought the trash to its limit, so one more than the limit may stay.
 * @evidence contracts/testing.md#distinguishing-cases The same overfull trash meets a program that ends by itself and one that a signal ends.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary project and starts no process.
 */
export async function test_a_run_brings_the_trash_to_its_limit_at_its_end(): Promise<void> {
  const project = new AuthoredLauncherProject();

  // 1.
  const plain = new AuthoredLauncherSystem();
  assert.equal((await project.run(plain)).code, 0);
  const trash = path.join(
    plain.programs[0]!.options.env!.TTSX_RUNTIME_CACHE_DIR!,
    RuntimeTrash.DIRNAME,
  );
  const overfill = (): void => {
    for (let time = 10; time < 12 + RuntimeTrash.LIMIT; ++time) {
      fs.mkdirSync(path.join(trash, `${time}-1-run`), { recursive: true });
      fs.writeFileSync(path.join(trash, `${time}-1-run`, "a.js"), "");
    }
  };

  // 2.
  overfill();
  assert.deepEqual(await project.run(plain), { code: 0, compiles: 0 });
  const waiting = fs.readdirSync(trash);
  assert.ok(waiting.length <= RuntimeTrash.LIMIT + 1, waiting.join(" "));

  // 3. The oldest tree is so deep that its deletion outlasts the program by
  // far.
  overfill();
  const oldest = path.join(trash, "09-1-run");
  fs.mkdirSync(path.join(oldest, ..."a".repeat(30)), { recursive: true });
  const ended = new AuthoredLauncherSystem(() => ({ signal: "SIGTERM" }));
  assert.deepEqual(await project.run(ended), { code: 1, compiles: 0 });
  assert.equal(fs.existsSync(oldest), true, "an ended program holds no exit");
}
