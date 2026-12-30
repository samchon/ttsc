import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { materializeLSPPluginManifest } from "../../../../../packages/ttsc/src/launcher/internal/ttscserver/materializeLSPPluginManifest";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the plugin manifest of a language server is private, and that its
 * directory goes with the session or with the failure.
 *
 * The Go host reads the file after the launcher wrote it. A file that stood
 * there before belongs to somebody else, so it must not be taken over.
 *
 * 1. Write a manifest and read it back. On Linux and macOS only its owner may read
 *    it. Dispose of it twice: the directory is gone, and one that appears later
 *    at the same place stays.
 * 2. Write one that JSON cannot carry, and one where a file stands already: the
 *    failure arrives as it is, and the directory is gone.
 * 3. Write into a path no system accepts: the failure of the cleanup is told
 *    beside that of the write.
 *
 * @evidence contracts/testing.md#behavioral-verification The production writer creates, refuses and removes real files.
 * @evidence contracts/testing.md#independent-expectations The manifest is authored here, and the native file system tells the mode, the error codes and what is left.
 * @evidence contracts/testing.md#distinguishing-cases A manifest that is written stands beside one that cannot be, a foreign file and a path with a NUL.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over test-owned folders; the allocator of the directory is injected, and no server starts.
 */
export function test_ttscserver_plugin_manifest_leaves_no_file_behind(): void {
  const root = TestProject.tmpdir("ttscserver-plugin-manifest-");
  const project = path.join(root, "project");
  const directory = path.join(root, "private");
  const write = (manifest: unknown) =>
    materializeLSPPluginManifest(manifest, project, () => directory);

  // 1.
  fs.mkdirSync(directory);
  const manifest = [{ binary: "플러그인", name: "lint" }];
  const written = write(manifest);
  assert.deepEqual(JSON.parse(fs.readFileSync(written.path, "utf8")), manifest);
  assert.equal(path.dirname(written.path), directory);
  if (process.platform !== "win32")
    assert.equal(fs.statSync(written.path).mode & 0o777, 0o600);
  written.dispose();
  assert.equal(fs.existsSync(directory), false);
  fs.mkdirSync(directory);
  written.dispose();
  assert.equal(
    fs.existsSync(directory),
    true,
    "a later directory is no more its own",
  );

  // 2.
  const circular: { self?: unknown } = {};
  circular.self = circular;
  assert.throws(() => write(circular), TypeError);
  assert.equal(fs.existsSync(directory), false);
  fs.mkdirSync(directory);
  fs.writeFileSync(path.join(directory, "plugins.json"), "[]");
  assert.throws(() => write(manifest), { code: "EEXIST" });
  assert.equal(fs.existsSync(directory), false);

  // 3.
  const refused = path.join(root, "a\0b");
  assert.throws(
    () => materializeLSPPluginManifest(manifest, project, () => refused),
    (error: unknown) => {
      assert.ok(error instanceof AggregateError);
      assert.deepEqual(
        error.errors.map((each: NodeJS.ErrnoException) => each.code),
        ["ERR_INVALID_ARG_VALUE", "ERR_INVALID_ARG_VALUE"],
      );
      return true;
    },
  );
}
