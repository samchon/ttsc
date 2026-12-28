import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { WatchBuildInfo } from "../../../../../packages/ttsc/src/compiler/internal/build/WatchBuildInfo";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a watch session keeps its upstream build info in one directory
 * outside the project and removes that directory alone.
 *
 * Two watches over the same sources must not share compiler state, and the
 * project must stay untouched (#1866). A reload keeps the files, so an edited
 * config re-checks only what moved.
 *
 * 1. Ask two sessions for their files: each has one directory of its own, outside
 *    the project, and nothing appears in the project. One whose project is gone
 *    has no files.
 * 2. Discard the emit state: the check state stays. Asking again names the same
 *    paths.
 * 3. Remove the first directory and put someone else's in place of the second:
 *    each session goes on in a new one (samchon/ttsc#2508), and the other's
 *    keeps its files.
 * 4. Replace the second session's directory once more and release both: the first
 *    one is gone, and the others stay.
 *
 * @evidence contracts/testing.md#behavioral-verification The production owner allocates, discards and releases real directories, and the filesystem is read after each step.
 * @evidence contracts/testing.md#independent-expectations Placement is judged by path.relative from the authored project, and each file's presence by the test's own writes.
 * @evidence contracts/testing.md#distinguishing-cases Two sessions, both file names, a repeated request, a removed and a replaced directory are separate observations.
 * @evidence contracts/testing.md#execution-ownership The unit owns its project and both sessions' directories and starts no process.
 */
export function test_watch_build_info_stays_private_until_its_session_ends(): void {
  const project = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-build-info-"),
  );
  assert.equal(
    new WatchBuildInfo().file(
      path.join(project, "absent"),
      [],
      "check.tsbuildinfo",
    ),
    undefined,
  );
  const sessions = [new WatchBuildInfo(), new WatchBuildInfo()] as const;
  const [check, emit, other] = [
    sessions[0].file(project, [], "check.tsbuildinfo"),
    sessions[0].file(project, [], "emit.tsbuildinfo"),
    sessions[1].file(project, [], "check.tsbuildinfo"),
  ];
  assert.ok(check !== undefined && emit !== undefined && other !== undefined);
  const directories = [path.dirname(check), path.dirname(other)] as const;
  const foreign = path.join(directories[1], "foreign");
  const renewed: string[] = [];
  try {
    assert.equal(path.dirname(emit), directories[0]);
    assert.notEqual(directories[0], directories[1]);
    for (const directory of directories) {
      const relative = path.relative(project, directory);
      assert.ok(
        path.isAbsolute(relative) || relative.split(path.sep)[0] === "..",
        `${directory} lies outside the project`,
      );
    }
    assert.deepEqual(fs.readdirSync(project), []);

    fs.writeFileSync(check, "check");
    fs.writeFileSync(emit, "emit");
    sessions[0].discard("emit.tsbuildinfo");
    sessions[0].discard("emit.tsbuildinfo");
    assert.deepEqual(fs.readdirSync(directories[0]), ["check.tsbuildinfo"]);
    assert.equal(sessions[0].file(project, [], "emit.tsbuildinfo"), emit);

    // The moved directory keeps its number, so the new one gets another.
    fs.renameSync(directories[1], `${directories[1]}-moved`);
    fs.mkdirSync(directories[1]);
    fs.writeFileSync(foreign, "not the session's");
    const foreignState = path.join(directories[1], "check.tsbuildinfo");
    fs.writeFileSync(foreignState, "not the session's");
    sessions[1].discard("check.tsbuildinfo");
    assert.equal(fs.existsSync(foreignState), true);

    // A session whose directory is gone or replaced goes on in another one.
    fs.rmSync(directories[0], { recursive: true });
    for (const [index, session] of sessions.entries()) {
      session.discard("emit.tsbuildinfo");
      const next = session.file(project, [], "plan-next.json");
      assert.ok(next !== undefined);
      renewed.push(path.dirname(next));
      assert.notEqual(renewed[index], directories[index]);
      fs.writeFileSync(next, "plan");
      assert.equal(session.file(project, [], "plan-next.json"), next);
    }

    // The release itself meets a directory replaced since the last use.
    fs.renameSync(renewed[1]!, `${renewed[1]!}-moved`);
    fs.mkdirSync(renewed[1]!);
    for (const session of sessions) session.release();
    for (const directory of [directories[0], renewed[0]!])
      assert.equal(fs.existsSync(directory), false);
    assert.equal(fs.existsSync(renewed[1]!), true);
    assert.equal(fs.existsSync(foreign), true);
  } finally {
    for (const session of sessions) session.release();
    for (const directory of [...directories, ...renewed])
      for (const left of [directory, `${directory}-moved`])
        fs.rmSync(left, { force: true, recursive: true });
  }
}
