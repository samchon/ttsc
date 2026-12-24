import { systemTempOutsideProject } from "../../../../../packages/ttsc/src/internal/systemTempOutsideProject";
import { TestProject } from "../../../../utils/src/TestProject";
import { assert, fs, path } from "../../internal/script-unit";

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
 * 2. Offer a temp directory inside an unmarked invocation directory, then mark
 *    that one, and observe the candidate accepted and refused through
 *    `invocationRoot`, while the same directory supplied as a selected root or
 *    as the project root always bounds placement.
 * 3. Offer the temp directory of a marked profile that is not the account's own
 *    and observe it refused.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production marker walk, candidate selector and child check on temp directories of owned fixtures.
 * @evidence contracts/testing.md#independent-expectations The fixture layout defines which directories hold markers and which roots contain the temp directory. The account home is an explicit argument, so the expectation never depends on the real profile.
 * @evidence contracts/testing.md#distinguishing-cases Exempt and unexempt home markers, an unmarked and a marked invocation directory, the same unmarked directory as a selected root and as the project root, a redirected profile, and child checks under each.
 * @evidence contracts/testing.md#execution-ownership The test calls repository source in process, starts no process and owns the fixture tree.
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

  const observe = (temporary: string) => {
    const listed = (owner: string, roots: readonly string[]): boolean =>
      [...systemTempOutsideProject.candidates(owner, roots, [temporary])].some(
        (entry) => entry.directory === temporary,
      );
    const child = path.join(ambient, "child");
    const roots = systemTempOutsideProject.invocationRoot(invocation);
    return {
      withInvocation: listed(project, roots),
      asSelected: listed(project, [invocation]),
      asProject: listed(invocation, []),
      child: systemTempOutsideProject.allowsChild(child, roots),
      selectedChild: systemTempOutsideProject.allowsChild(child, [invocation]),
    };
  };

  assert.deepEqual(observe(ambient), {
    withInvocation: true,
    asSelected: false,
    asProject: false,
    child: true,
    selectedChild: false,
  });

  fs.writeFileSync(path.join(invocation, "package.json"), "{}\n");
  const marked = observe(ambient);
  assert.equal(marked.withInvocation, false);
  assert.equal(marked.child, false);

  // A redirected profile is not the account's own home.
  assert.equal(observe(profileTemp).withInvocation, false);
}
