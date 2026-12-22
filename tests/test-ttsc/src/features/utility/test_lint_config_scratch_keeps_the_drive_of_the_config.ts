import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createConfigLoaderTempDirectory } from "../../../../../packages/lint/src/createTtscPlugin";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the scratch of a lint config evaluator stays on the drive the config
 * path names. TypeScript-Go refuses a program whose loader and config are on
 * different Windows drives (TS6059), and a junction hides the drive a path
 * really leads to.
 *
 * 1. Author a project on this checkout's drive and a second root on another one.
 * 2. Name a temp junction that leads to the other drive, then the project itself
 *    through a junction on the other drive.
 * 3. Require the scratch on the drive of the config's spelling, or an error that
 *    names that drive when nothing on it can hold one.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the real allocator with every input, its environment included, over native junctions between two volumes, and reads the physical parent of each directory it creates.
 * @evidence contracts/testing.md#independent-expectations The authored roots and the drive each stands on fix the only acceptable parent of every row.
 * @evidence contracts/testing.md#distinguishing-cases A junctioned temp on the wrong physical drive, a config whose spelling and physical project differ in drive, an identity store and an account temp on the right drive, and no owner there separate the config's lexical drive from every physical one.
 * @evidence contracts/testing.md#execution-ownership This Windows utility unit runs in process over directories TestProject owns, and skips a host without a second writable volume.
 */
export function test_lint_config_scratch_keeps_the_drive_of_the_config():
  | void
  | false {
  if (process.platform !== "win32") return false;
  const near = path.dirname(
    fs.realpathSync.native(TestProject.WORKSPACE_ROOT),
  );
  const drive = (location: string): string =>
    path.parse(location).root.toLowerCase();
  const far = [process.env.LOCALAPPDATA, process.env.RUNNER_TEMP, os.tmpdir()]
    .filter((candidate) => candidate !== undefined && fs.existsSync(candidate))
    .map((candidate) => fs.realpathSync.native(candidate!))
    .find((candidate) => drive(candidate) !== drive(near));
  if (far === undefined) return false;

  const here = TestProject.tmpdir("ttsc-lint-scratch-near-", near);
  const there = TestProject.tmpdir("ttsc-lint-scratch-far-", far);
  const directory = (...names: [string, ...string[]]): string => {
    const location = path.join(...names);
    fs.mkdirSync(location, { recursive: true });
    return location;
  };
  const project = directory(here, "project");
  // The nearest installation is on the project's physical drive and blocked, so
  // no row can fall back to one above these roots.
  fs.writeFileSync(path.join(directory(project, "node_modules"), ".cache"), "");
  const identitiesHere = directory(here, "identities");
  const accountHere = directory(here, "Temp");
  const identitiesThere = directory(there, "identities");
  const accountThere = directory(there, "Temp");
  const tempAlias = path.join(here, "temp-alias");
  const projectAlias = path.join(there, "project-alias");
  fs.symlinkSync(accountThere, tempAlias, "junction");
  fs.symlinkSync(project, projectAlias, "junction");

  const allocate = (
    owner: string,
    temp: string,
    record: string,
    environment: NodeJS.ProcessEnv = {},
  ): string => {
    const scratch = createConfigLoaderTempDirectory(
      path.join(owner, "lint.config.ts"),
      temp,
      record,
      owner,
      environment,
    );
    fs.rmdirSync(scratch);
    return path.dirname(scratch);
  };
  const refusal = (root: string) => (error: unknown) =>
    error instanceof Error &&
    error.message.includes(`no writable temporary directory on ${root}`);

  // The temp is spelled on the config's drive but leads to the other one.
  assert.equal(allocate(project, tempAlias, here), identitiesHere);
  assert.equal(
    allocate(project, tempAlias, "", { TEMP: tempAlias, LOCALAPPDATA: here }),
    accountHere,
  );
  assert.throws(
    () => allocate(project, tempAlias, there, { LOCALAPPDATA: there }),
    refusal(path.parse(project).root),
  );

  // The config is spelled on the other drive than its project stands on.
  assert.equal(allocate(projectAlias, accountThere, here), accountThere);
  assert.equal(allocate(projectAlias, accountHere, there), identitiesThere);
  assert.equal(
    allocate(projectAlias, accountHere, "", { LOCALAPPDATA: there }),
    accountThere,
  );
  assert.throws(
    () => allocate(projectAlias, accountHere, here, { LOCALAPPDATA: here }),
    refusal(path.parse(projectAlias).root),
  );
}
