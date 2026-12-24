import { createProjectTempDirectory } from "../../../../../packages/ttsc/src/internal/createProjectTempDirectory";
import { systemTempOutsideProject } from "../../../../../packages/ttsc/src/internal/systemTempOutsideProject";
import { TestProject } from "../../../../utils/src/TestProject";
import { assert, fs, path } from "../../internal/script-unit";

/**
 * Verifies the project's private installation directory that every owner of
 * private state falls back to when no system temporary directory qualifies.
 *
 * A project whose every system temp candidate is refused, such as a project at
 * the Windows account home or a container's root, failed or turned off each
 * owner separately. The selector now ends with one verified location. A test
 * cannot disqualify the real account temp directory, so the location is
 * selected directly and through the candidate order.
 *
 * 1. Select the installation directory of a project with `node_modules`, which
 *    creates `node_modules/.cache/ttsc/temp`, and find it after every system
 *    candidate. A look for the present one finds nothing before and creates
 *    nothing.
 * 2. Qualify a deterministic child inside it, and recognize the directory and a
 *    nested child as inside it, but not a sibling below `node_modules/.cache`
 *    or `node_modules/.cache/ttsc`.
 * 3. Refuse a linked `.cache`, a file at `.cache/ttsc` and a project without an
 *    installation, without writing through them.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production selector, child check and allocator on owned fixture projects and asserts the created, selected or refused directories.
 * @evidence contracts/testing.md#independent-expectations The documented `node_modules/.cache/ttsc/temp` layout and the fixture's own links and files define every expected result.
 * @evidence contracts/testing.md#distinguishing-cases An installation, an ancestor installation, a child inside and a sibling outside the private directory, a linked `.cache`, a file at `.cache/ttsc`, no installation, and an ordinary allocation that stays in system temp.
 * @evidence contracts/testing.md#execution-ownership A unit test that calls repository source in-process on its own temporary tree and removes its link before cleanup.
 */
export function test_systemtempoutsideproject_ends_with_the_installation_temp(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-installation-temp-"),
  );
  const project = path.join(root, "project");
  const nested = path.join(project, "packages", "app");
  fs.mkdirSync(path.join(project, "node_modules"), { recursive: true });
  fs.mkdirSync(nested, { recursive: true });
  fs.writeFileSync(path.join(project, "package.json"), "{}\n");
  const expected = path.join(project, "node_modules", ".cache", "ttsc", "temp");

  assert.equal(
    systemTempOutsideProject.presentInstallationTemp(nested),
    undefined,
  );
  assert.deepEqual(fs.readdirSync(path.join(project, "node_modules")), []);
  assert.equal(systemTempOutsideProject.installationTemp(nested), expected);
  assert.equal(fs.lstatSync(expected).isDirectory(), true);
  assert.equal(
    systemTempOutsideProject.presentInstallationTemp(nested),
    expected,
  );
  const candidates = [...systemTempOutsideProject.candidates(project)].map(
    (entry) => entry.directory,
  );
  assert.equal(candidates.at(-1), expected);
  assert.ok(candidates.length > 1, JSON.stringify(candidates));

  assert.equal(
    systemTempOutsideProject.allowsChild(path.join(expected, "ttsx-dep"), [
      project,
    ]),
    true,
  );
  assert.equal(
    systemTempOutsideProject.allowsChild(
      path.join(project, "node_modules", ".cache", "other"),
      [project],
    ),
    false,
  );
  assert.equal(systemTempOutsideProject.withinInstallationTemp(expected), true);
  assert.equal(
    systemTempOutsideProject.withinInstallationTemp(
      path.join(expected, "ttsc-unplugin-x", "nested"),
    ),
    true,
  );
  assert.equal(
    systemTempOutsideProject.withinInstallationTemp(
      path.join(project, "node_modules", ".cache", "ttsc", "other"),
    ),
    false,
  );

  const ordinary = createProjectTempDirectory("ttsc-installation-", project);
  try {
    assert.equal(ordinary.startsWith(project + path.sep), false);
  } finally {
    fs.rmdirSync(ordinary);
  }

  const linked = path.join(root, "linked");
  const source = path.join(root, "source");
  fs.mkdirSync(path.join(linked, "node_modules"), { recursive: true });
  fs.mkdirSync(source);
  const link = path.join(linked, "node_modules", ".cache");
  fs.symlinkSync(source, link, "junction");
  try {
    assert.equal(systemTempOutsideProject.installationTemp(linked), undefined);
    assert.deepEqual(fs.readdirSync(source), []);
    fs.mkdirSync(path.join(source, "ttsc", "temp"), { recursive: true });
    assert.equal(
      systemTempOutsideProject.presentInstallationTemp(linked),
      undefined,
    );
  } finally {
    if (process.platform === "win32") fs.rmdirSync(link);
    else fs.unlinkSync(link);
  }

  const blocked = path.join(root, "blocked");
  fs.mkdirSync(path.join(blocked, "node_modules", ".cache"), {
    recursive: true,
  });
  fs.writeFileSync(path.join(blocked, "node_modules", ".cache", "ttsc"), "x");
  assert.equal(systemTempOutsideProject.installationTemp(blocked), undefined);
  assert.deepEqual(
    fs.readdirSync(path.join(blocked, "node_modules", ".cache")),
    ["ttsc"],
  );

  // Without its own installation, a project never gains one; any result can
  // only come from an installation above the fixture.
  const bare = path.join(root, "bare");
  fs.mkdirSync(bare);
  const outside = systemTempOutsideProject.installationTemp(bare);
  assert.equal(outside?.startsWith(root + path.sep) ?? false, false);
  assert.deepEqual(fs.readdirSync(bare), []);
}
