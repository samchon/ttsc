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
 * 1. Ask two sessions for their files: each has one directory of its own,
 *    outside the project, and nothing appears in the project.
 * 2. Discard the emit state: the check state stays. Asking again names the same
 *    paths.
 * 3. Release both: the first directory is gone. The second was replaced by a
 *    directory of someone else meanwhile, which stays.
 *
 * @evidence contracts/testing.md#behavioral-verification The production owner allocates, discards and releases real directories, and the filesystem is read after each step.
 * @evidence contracts/testing.md#independent-expectations Placement is judged by path.relative from the authored project, and each file's presence by the test's own writes.
 * @evidence contracts/testing.md#distinguishing-cases Two sessions, both file names, a repeated request and a replaced directory are separate observations.
 * @evidence contracts/testing.md#execution-ownership The unit owns its project and both sessions' directories and starts no process.
 */
export function test_watch_build_info_stays_private_until_its_session_ends(): void {
  const project = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-build-info-"),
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
    for (const session of sessions) session.release();
    assert.equal(fs.existsSync(directories[0]), false);
    assert.equal(fs.existsSync(foreign), true);
  } finally {
    for (const session of sessions) session.release();
    for (const directory of [...directories, `${directories[1]}-moved`])
      fs.rmSync(directory, { force: true, recursive: true });
  }
}
