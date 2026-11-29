import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

import { systemTempOutsideProject } from "../../../../../packages/ttsc/src/internal/systemTempOutsideProject";
import { TestProject } from "../../../../utils/src/TestProject";
import { assert, fs, path, workspaceRoot } from "../../internal/script-unit";

/**
 * Verifies that only real project boundaries refuse a system temporary
 * directory.
 *
 * A `package.json` in the account's home directory, or a shell started in the
 * home directory, refused every Windows temp candidate, which disabled the
 * other-drive clock reference and the per-user caches.
 *
 * 1. Check that a marker at the exempt account home does not mark its temp
 *    directory, while a marker elsewhere in the ancestry still does.
 * 2. In a Node child, point TEMP into an unmarked invocation directory, then mark
 *    it, and observe the candidate accepted and refused through
 *    `invocationRoot`, while the same directory supplied as a selected root or
 *    as the project root always bounds placement.
 * 3. Redirect the profile variables into a marked directory and observe its temp
 *    directories refused.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production marker walk directly and the candidate selector and child check in a Node child whose TEMP and profile variables point into owned fixtures.
 * @evidence contracts/testing.md#independent-expectations The fixture layout defines which directories hold markers and which roots contain the temp directory. The account home is an explicit argument, so the expectation never depends on the real profile.
 * @evidence contracts/testing.md#distinguishing-cases Exempt and unexempt home markers, an unmarked and a marked invocation directory, the same unmarked directory as a selected root and as the project root, a redirected profile, and child checks under each.
 * @evidence contracts/testing.md#execution-ownership A unit test that spawns one bounded Node child running repository source through the unit loader. The test owns the fixture tree and the child environment.
 */
export function test_systemtempoutsideproject_exempts_the_account_home_and_unmarked_roots(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-temp-qualification-"),
  );
  const home = path.join(root, "home");
  const profileTemp = path.join(home, "AppData", "Local", "Temp");
  fs.mkdirSync(profileTemp, { recursive: true });
  fs.writeFileSync(path.join(home, "package.json"), "{}\n");
  assert.equal(
    systemTempOutsideProject.markedAncestry(profileTemp, home),
    false,
  );
  assert.equal(
    systemTempOutsideProject.markedAncestry(profileTemp, undefined),
    true,
  );
  fs.writeFileSync(path.join(home, "AppData", "tsconfig.json"), "{}\n");
  assert.equal(
    systemTempOutsideProject.markedAncestry(profileTemp, home),
    true,
  );
  fs.rmSync(path.join(home, "AppData", "tsconfig.json"));

  const invocation = path.join(root, "invocation");
  const ambient = path.join(invocation, "temp");
  const project = path.join(root, "project");
  fs.mkdirSync(ambient, { recursive: true });
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, "tsconfig.json"), "{}\n");

  const selector = JSON.stringify(
    path.join(
      workspaceRoot,
      "packages/ttsc/src/internal/systemTempOutsideProject.ts",
    ),
  );
  const run = (env: NodeJS.ProcessEnv) => {
    const script = `
      const { systemTempOutsideProject } = require(${selector});
      const [project, invocation, ambient] = JSON.parse(process.argv[1]);
      const listed = (owner, roots) =>
        [...systemTempOutsideProject.candidates(owner, roots)].map((entry) => entry.directory);
      process.stdout.write(JSON.stringify({
        withInvocation: listed(project, systemTempOutsideProject.invocationRoot(invocation)),
        asSelected: listed(project, [invocation]),
        asProject: listed(invocation, []),
        child: systemTempOutsideProject.allowsChild(
          require("node:path").join(ambient, "child"),
          systemTempOutsideProject.invocationRoot(invocation),
        ),
        selectedChild: systemTempOutsideProject.allowsChild(
          require("node:path").join(ambient, "child"),
          [invocation],
        ),
      }));
    `;
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        pathToFileURL(
          path.join(workspaceRoot, "config/register-unit-loader.mjs"),
        ).href,
        "-e",
        script,
        JSON.stringify([project, invocation, ambient]),
      ],
      {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, ...env },
        timeout: 60_000,
      },
    );
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout) as {
      withInvocation: string[];
      asSelected: string[];
      asProject: string[];
      child: boolean;
      selectedChild: boolean;
    };
  };
  const ambientEnv = { TEMP: ambient, TMP: ambient, TMPDIR: ambient };

  const unmarked = run(ambientEnv);
  assert.ok(
    unmarked.withInvocation.includes(ambient),
    JSON.stringify(unmarked),
  );
  assert.equal(unmarked.asSelected.includes(ambient), false);
  assert.equal(unmarked.asProject.includes(ambient), false);
  assert.equal(unmarked.child, true);
  assert.equal(unmarked.selectedChild, false);

  fs.writeFileSync(path.join(invocation, "package.json"), "{}\n");
  const marked = run(ambientEnv);
  assert.equal(marked.withInvocation.includes(ambient), false);
  assert.equal(marked.child, false);

  const redirected = run({
    TEMP: profileTemp,
    TMP: profileTemp,
    TMPDIR: profileTemp,
    USERPROFILE: home,
    HOME: home,
  });
  assert.equal(redirected.withInvocation.includes(profileTemp), false);
}
