import { createProjectTempDirectory } from "../../../../../packages/ttsc/src/internal/createProjectTempDirectory";
import { systemTempOutsideProject } from "../../../../../packages/ttsc/src/internal/systemTempOutsideProject";
import { TestProject } from "../../../../utils/src/TestProject";
import { assert, fs, path } from "../../internal/script-unit";

/**
 * Verifies private state goes only to a directory that was seen to exist, to
 * take an entry and to lie outside every project, and that a run without one
 * says so.
 *
 * A temp variable can name a removed, a relative or a read-only directory. A
 * selector that believed it would write into the project, or fail far away from
 * the cause.
 *
 * 1. Offer a relative, a missing, a repeated and a usable name beside a file.
 * 2. Select the installation directory of a missing project, of one whose
 *    `node_modules` leads to another store, and of one that takes no entry.
 * 3. Allocate without a usable directory, past a read-only one, and with an error
 *    that no other directory can repair.
 * 4. On Linux, bound a project whose name is no UTF-8 text, and offer that name as
 *    a temporary directory beside the folder its lossy decoding would name.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production selector and allocator on owned directories and compares the chosen places and the thrown errors.
 * @evidence contracts/testing.md#independent-expectations The authored directories, links and permissions decide every place.
 * @evidence contracts/testing.md#distinguishing-cases Every refused name stands beside a usable one, and each allocation differs from its neighbor in one candidate.
 * @evidence contracts/testing.md#execution-ownership A unit over one private folder that starts no process. It restores each changed permission and removes the undecodable name itself.
 */
export function test_systemtempoutsideproject_refuses_what_it_cannot_verify(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-unverified-temp-"),
  );
  const folder = (...names: string[]): string => {
    const directory = path.join(root, ...names);
    fs.mkdirSync(directory, { recursive: true });
    return directory;
  };
  // A file at the place of its private folder leaves the project without one,
  // so no installation above the fixture can answer either.
  const project = folder("project");
  folder("project", "node_modules", ".cache");
  fs.writeFileSync(
    path.join(project, "node_modules", ".cache", "ttsc"),
    "file",
  );
  const temporary = folder("temporary");
  const other = folder("other");
  const missing = path.join(root, "missing");
  const file = path.join(root, "file");
  fs.writeFileSync(file, "file");

  // 1. Candidates.
  assert.deepEqual(
    [
      ...systemTempOutsideProject.candidates(
        project,
        [],
        ["temporary", missing, file, temporary, temporary, other],
      ),
    ],
    [temporary, other].map((directory) => ({
      directory,
      spelling: directory,
    })),
  );
  assert.deepEqual(systemTempOutsideProject.invocationRoot(missing), [missing]);

  // 2. Installations.
  const select = (directory: string) => [
    systemTempOutsideProject.presentInstallationTemp(directory),
    systemTempOutsideProject.installationTemp(directory),
  ];
  assert.deepEqual(select(missing), [undefined, undefined]);
  assert.equal(fs.existsSync(missing), false);
  const store = folder("store");
  const linked = folder("linked");
  fs.symlinkSync(store, path.join(linked, "node_modules"), "junction");
  assert.deepEqual(select(linked), [undefined, undefined]);
  assert.deepEqual(fs.readdirSync(store), []);

  // 3. Allocations.
  const allocate = (
    temporaries: Iterable<string>,
    prefix = "ttsc-unverified-",
  ): string => createProjectTempDirectory(prefix, project, [], temporaries);
  assert.throws(() => allocate([missing, file]), {
    message: `ttsc: no existing system temporary directory outside ${project}`,
  });
  assert.equal(path.dirname(allocate([temporary, other])), temporary);
  let offered = 0;
  assert.throws(
    () =>
      allocate(
        (function* () {
          for (const directory of [temporary, other]) {
            ++offered;
            yield directory;
          }
        })(),
        path.join("absent", "ttsc-"),
      ),
    { name: "TypeError" },
  );
  assert.equal(offered, 1, "another directory cannot repair this error");

  // The system's administrator writes everywhere, and Windows has no such mode.
  if (process.getuid !== undefined && process.getuid() !== 0) {
    const refused = folder("refused");
    const modules = folder("closed", "node_modules");
    for (const directory of [refused, modules]) fs.chmodSync(directory, 0o555);
    try {
      assert.deepEqual(select(path.dirname(modules)), [undefined, undefined]);
      assert.equal(path.dirname(allocate([refused, other])), other);
      assert.throws(() => allocate([refused]), { code: "EACCES" });
    } finally {
      for (const directory of [refused, modules])
        fs.chmodSync(directory, 0o755);
    }
  }

  // 4. Only Linux stores a name that is no text.
  if (process.platform === "linux") {
    const parent = folder("parent");
    const bytes = Buffer.concat([
      Buffer.from(parent + path.sep),
      Buffer.from([0x70, 0xff]),
    ]);
    const link = path.join(root, "undecodable");
    fs.mkdirSync(bytes);
    try {
      fs.symlinkSync(bytes, link);
      folder("parent", "p\ufffd");
      assert.deepEqual(
        [...systemTempOutsideProject.candidates(project, [], [link])],
        [],
        "neither the link nor the folder its target decodes to",
      );
      assert.deepEqual(select(link), [undefined, undefined]);
      assert.equal(systemTempOutsideProject.allowsChild(parent, [link]), false);
      assert.equal(systemTempOutsideProject.allowsChild(other, [link]), true);
    } finally {
      fs.rmdirSync(bytes);
    }
  }
}
