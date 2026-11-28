import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

import { TestProject } from "../../../../utils/src/TestProject";
import { assert, fs, path, workspaceRoot } from "../../internal/script-unit";

/**
 * Verifies the record-store parent that project scratch falls back to when no
 * system temporary directory qualifies, and the ordinary system placement.
 *
 * A project marker above every system temp parent failed every plugin build.
 * The allocator and the tool working directory now fall back to the project's
 * record store `identities` directory. A test cannot disqualify the real
 * account temp directory, so the fallback parent is selected directly.
 *
 * 1. Allocate and select a parent normally, and observe a system temp parent.
 * 2. Select the store parent of a project without a store, which opens it, and
 *    select it again, which reuses it.
 * 3. Observe that a project whose cache path is a file has no store parent and
 *    gains no store.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production allocator, parent selector and store parent selector in a Node child with a controlled environment and asserts the selected or created directories.
 * @evidence contracts/testing.md#independent-expectations The default workspace cache layout `node_modules/.cache/ttsc` and its `identities` child define the expected store parent. The system parents come from the selector itself.
 * @evidence contracts/testing.md#distinguishing-cases Ordinary allocation and parent selection keep a system parent. The store parent is opened when absent and reused when present, and a file at the cache path yields none.
 * @evidence contracts/testing.md#execution-ownership A unit test that spawns one bounded Node child running repository source through the unit loader. The test owns both fixture projects and removes the system allocation.
 */
export function test_createprojecttempdirectory_falls_back_to_the_project_record_store(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-project-scratch-"),
  );
  const project = path.join(root, "project");
  const blocked = path.join(root, "blocked");
  for (const directory of [project, blocked]) {
    fs.mkdirSync(path.join(directory, "node_modules"), { recursive: true });
    fs.writeFileSync(path.join(directory, "package.json"), "{}\n");
  }
  const blockedCache = path.join(blocked, "node_modules", ".cache", "ttsc");
  fs.mkdirSync(path.dirname(blockedCache));
  fs.writeFileSync(blockedCache, "not a directory\n");

  const source = (file: string): string =>
    JSON.stringify(path.join(workspaceRoot, "packages/ttsc/src", file));
  const script = `
    const { createProjectTempDirectory } = require(${source("internal/createProjectTempDirectory.ts")});
    const { systemTempOutsideProject } = require(${source("internal/systemTempOutsideProject.ts")});
    const [project, blocked] = JSON.parse(process.argv[1]);
    const identities = require("node:path").join(project, "node_modules", ".cache", "ttsc", "identities");
    const before = require("node:fs").existsSync(identities);
    process.stdout.write(JSON.stringify({
      system: [...systemTempOutsideProject.candidates(project)].map((entry) => entry.directory),
      ordinary: createProjectTempDirectory("ttsc-scratch-", project),
      ordinaryParent: createProjectTempDirectory.parent(project),
      before,
      opened: createProjectTempDirectory.storeParent(project) ?? null,
      reused: createProjectTempDirectory.storeParent(project) ?? null,
      refused: createProjectTempDirectory.storeParent(blocked) ?? null,
    }));
  `;
  const env = { ...process.env };
  delete env.TTSC_CACHE_DIR;
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      pathToFileURL(path.join(workspaceRoot, "config/register-unit-loader.mjs"))
        .href,
      "-e",
      script,
      JSON.stringify([project, blocked]),
    ],
    { cwd: root, encoding: "utf8", env, timeout: 60_000 },
  );
  assert.equal(result.status, 0, result.stderr);
  const observed = JSON.parse(result.stdout) as {
    system: string[];
    ordinary: string;
    ordinaryParent: string;
    before: boolean;
    opened: string | null;
    reused: string | null;
    refused: string | null;
  };
  try {
    assert.notEqual(observed.system.length, 0);
    assert.ok(observed.system.includes(path.dirname(observed.ordinary)));
    assert.ok(observed.system.includes(observed.ordinaryParent));
    const identities = path.join(
      project,
      "node_modules",
      ".cache",
      "ttsc",
      "identities",
    );
    assert.equal(observed.before, false);
    assert.equal(observed.opened, identities);
    assert.equal(observed.reused, identities);
    assert.equal(observed.refused, null);
    assert.equal(fs.readFileSync(blockedCache, "utf8"), "not a directory\n");
    assert.deepEqual(fs.readdirSync(path.dirname(blockedCache)), ["ttsc"]);
  } finally {
    fs.rmSync(observed.ordinary, { recursive: true });
  }
}
